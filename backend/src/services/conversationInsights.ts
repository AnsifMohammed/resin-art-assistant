import { GoogleGenAI } from "@google/genai";
import { config } from "../config.ts";
import { logger } from "../lib/logger.ts";

export interface InsightMessage {
  direction: "inbound" | "outbound";
  senderType: string;
  content: string | null;
  createdAt: Date;
}

export interface ExtractedOrderDraft {
  customerName: string;
  customerPhone: string | null;
  channel: "whatsapp" | "instagram";
  shippingAddress: string | null;
  fulfillmentType: "pickup" | "delivery";
  summary: string;
  productName: string | null;
  customizationsNote: string | null;
}

function getGenAiClient(): GoogleGenAI | null {
  if (!config.GEMINI_API_KEY) return null;
  return new GoogleGenAI({ apiKey: config.GEMINI_API_KEY });
}

/** Deterministic fallback summary when AI key is absent or call fails. */
export function buildFallbackSummary(msgs: InsightMessage[], customerName: string): string {
  const inbound = msgs.filter((m) => m.direction === "inbound" && m.content?.trim());
  const lastInbound = inbound[inbound.length - 1]?.content?.trim() || "";
  const firstInbound = inbound[0]?.content?.trim() || "";
  const snippet = (lastInbound || firstInbound || "No text messages yet").slice(0, 140);
  if (inbound.length === 0) {
    return `${customerName}: Outbound message sent, awaiting reply.`;
  }
  if (inbound.length === 1) {
    return `${customerName} asked: "${snippet}"`;
  }
  return `${customerName} (${inbound.length} msgs): Latest — "${snippet}"`;
}

/** Summarize a conversation for hover tooltips and order notes. */
export async function summarizeConversationMessages(
  msgs: InsightMessage[],
  customerName: string,
): Promise<string> {
  const recent = msgs
    .filter((m) => m.content && m.content.trim().length > 0)
    .slice(-30);

  if (recent.length === 0) {
    return `${customerName}: No messages yet.`;
  }

  const ai = getGenAiClient();
  if (!ai) {
    return buildFallbackSummary(recent, customerName);
  }

  try {
    const transcript = recent
      .map((m) => `${m.direction === "inbound" ? customerName : "Studio"}: ${m.content!.trim()}`)
      .join("\n");

    const res = await ai.models.generateContent({
      model: config.GEMINI_MODEL,
      contents: [
        `You are summarizing a recruitment agency candidate conversation for the recruiter's dashboard.`,
        `Write a detailed summary in 3-5 sentences covering:`,
        `1. What role or opportunity the candidate is looking for (job title, location, shift, experience level)`,
        `2. Key details discussed (expected salary/CTC, notice period, resume/CV status, interview availability)`,
        `3. Current status (new enquiry, screening in progress, shortlisted, interview scheduled, offer/follow-up, complaint, etc.)`,
        `4. Any pending action items (recruiter needs to schedule interview, candidate needs to share resume, etc.)`,
        ``,
        `Use the candidate's name. Be specific — include role names, experience, salary expectations, and dates mentioned. Do not use generic filler.`,
        ``,
        transcript,
      ].join("\n"),
    });

    const text = res.text?.trim();
    if (text) return text.slice(0, 800);
  } catch (err) {
    logger.warn({ err }, "AI conversation summary failed, using fallback");
  }

  return buildFallbackSummary(recent, customerName);
}

/** Extract address, fulfillment type, product hints, and order summary from chat. */
export async function extractOrderDraftFromMessages(params: {
  msgs: InsightMessage[];
  customerName: string;
  handleOrPhone: string;
  channelType: "whatsapp" | "instagram";
  city: string | null;
  productNames: string[];
}): Promise<ExtractedOrderDraft> {
  const { msgs, customerName, handleOrPhone, channelType, city, productNames } = params;
  const recent = msgs.filter((m) => m.content && m.content.trim().length > 0).slice(-25);

  const phoneFromHandle =
    channelType === "whatsapp" && /\d{7,}/.test(handleOrPhone)
      ? handleOrPhone
      : null;

  const fullText = recent.map((m) => m.content || "").join("\n");
  const isPickupHeuristic = /\b(pick\s*up|pickup|collect\s+from\s+studio|self\s*collect)\b/i.test(fullText);

  // Heuristic phone extraction from messages
  const phoneMatch = fullText.match(/(?:\+?91[-\s]?)?[6-9]\d{9}/);
  const detectedPhone = phoneFromHandle || (phoneMatch ? phoneMatch[0].replace(/\s+/g, "") : null);

  // Heuristic matched product
  const lowerText = fullText.toLowerCase();
  const matchedProduct = productNames.find((p) => lowerText.includes(p.toLowerCase())) ?? null;

  const fallbackSummary = buildFallbackSummary(recent, customerName);

  const ai = getGenAiClient();
  if (!ai || recent.length === 0) {
    return {
      customerName,
      customerPhone: detectedPhone,
      channel: channelType,
      shippingAddress: city || null,
      fulfillmentType: isPickupHeuristic ? "pickup" : "delivery",
      summary: fallbackSummary,
      productName: matchedProduct,
      customizationsNote: null,
    };
  }

  try {
    const transcript = recent
      .map((m) => `${m.direction === "inbound" ? "Customer" : "Studio"}: ${m.content!.trim()}`)
      .join("\n");

    const prompt = `Extract candidate/lead details from this recruitment agency chat as strict JSON only (no markdown):
{
  "customerName": "string or null",
  "customerPhone": "string or null",
  "shippingAddress": "full delivery address with pincode if mentioned, else null",
  "fulfillmentType": "pickup" or "delivery",
  "productName": "closest matching product from [${productNames.slice(0, 20).join(", ")}] or mentioned product, else null",
  "customizationsNote": "colour, size, engraving, flowers/items inside, or null",
  "summary": "concise 1-2 sentence order & enquiry summary for order notes"
}

Chat:
${transcript}`;

    const res = await ai.models.generateContent({
      model: config.GEMINI_MODEL,
      contents: prompt,
      config: { responseMimeType: "application/json" },
    });

    const raw = res.text?.trim();
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ExtractedOrderDraft>;
      return {
        customerName: parsed.customerName || customerName,
        customerPhone: parsed.customerPhone || detectedPhone,
        channel: channelType,
        shippingAddress: parsed.shippingAddress || city || null,
        fulfillmentType: parsed.fulfillmentType === "pickup" ? "pickup" : "delivery",
        summary: parsed.summary || fallbackSummary,
        productName: parsed.productName || matchedProduct,
        customizationsNote: parsed.customizationsNote || null,
      };
    }
  } catch (err) {
    logger.warn({ err }, "AI order draft extraction failed, using fallback");
  }

  return {
    customerName,
    customerPhone: detectedPhone,
    channel: channelType,
    shippingAddress: city || null,
    fulfillmentType: isPickupHeuristic ? "pickup" : "delivery",
    summary: fallbackSummary,
    productName: matchedProduct,
    customizationsNote: null,
  };
}

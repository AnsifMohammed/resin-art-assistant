import {
  pgTable, pgEnum, text, boolean,
  jsonb, timestamp, uniqueIndex, index,
  integer, numeric, date, check, unique, foreignKey
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { nanoid } from "nanoid";

// Helpers
const now = () => new Date();
const id = () => text("id").primaryKey().$defaultFn(() => nanoid());
const businessId = () => text("business_id").notNull();
const createdAt = () => timestamp("created_at").notNull().defaultNow();
const updatedAt = () => timestamp("updated_at").notNull().defaultNow().$onUpdate(now);

// ─── Enums ────────────────────────────────────────────────────────────────────

export const roleEnum = pgEnum("role", ["super_admin", "hr_manager", "team_lead", "employee"]);

export const leadStageEnum = pgEnum("lead_stage", [
  "new", "screened", "shortlisted", "interview", "placed", "rejected"
]);

export const channelTypeEnum = pgEnum("channel_type", ["instagram", "whatsapp"]);

export const convStateEnum = pgEnum("conv_state", [
  "ai_active", "escalated", "owner_handling", "paused"
]);

export const convTagEnum = pgEnum("conv_tag", [
  "new_enquiry", "screening", "interview_scheduled",
  "offer_sent", "follow_up"
]);

export const directionEnum = pgEnum("direction", ["inbound", "outbound"]);

export const senderTypeEnum = pgEnum("sender_type", [
  "customer", "ai", "owner", "staff", "system"
]);

export const deliveryStatusEnum = pgEnum("delivery_status", [
  "queued", "sent", "delivered", "read", "failed"
]);

export const escalationReasonEnum = pgEnum("escalation_reason", [
  "intent_complaint", "intent_refund", "intent_unknown",
  "missing_facts", "always_escalate_phrase",
  "payment_claim", "unapproved_intent", "parse_error", "manual",
  "intent_off_topic", "intent_payment", "intent_salary_query", "window_closed"
]);

export const paymentKindEnum = pgEnum("payment_kind", ["advance", "balance", "other"]);

export const paymentStatusEnum = pgEnum("payment_status", ["pending", "paid", "void"]);


export const templateChannelEnum = pgEnum("template_channel", ["whatsapp", "instagram", "both"]);

export const metaTemplateStatusEnum = pgEnum("meta_template_status", [
  "not_submitted", "pending", "approved", "rejected"
]);

export const orderStatusEnum = pgEnum("order_status", [
  "pending", "confirmed", "in_production", "ready",
  "dispatched", "delivered", "cancelled"
]);

export const broadcastStatusEnum = pgEnum("broadcast_status", [
  "draft", "scheduled", "sending", "sent", "cancelled", "failed"
]);

export const broadcastSegmentEnum = pgEnum("broadcast_segment", [
  "all", "favourites", "priority", "previous_buyers",
  "repeat_buyers", "new", "never_ordered", "inactive",
  "screened", "shortlisted", "interview", "placed", "rejected"
]);

export const recipientStatusEnum = pgEnum("recipient_status", [
  "pending", "sent", "delivered", "read", "failed"
]);

export const igReplyModeEnum = pgEnum("ig_reply_mode", [
  "none", "public", "dm", "both"
]);

export const igCommentCategoryEnum = pgEnum("ig_comment_category", [
  "price", "custom_order", "availability",
  "job_enquiry", "how_to_apply", "salary", "eligibility",
  "compliment", "question", "complaint", "spam", "other"
]);

export const igCommentActionEnum = pgEnum("ig_comment_action", [
  "pending", "replied_public", "dm_sent", "replied_both", "skipped", "dismissed", "needs_attention", "failed"
]);

// ─── Tables ───────────────────────────────────────────────────────────────────

// One row per business (SaaS-ready)
export const businesses = pgTable("businesses", {
  id: id(),
  name: text("name").notNull(),
  metaConfig: jsonb("meta_config").default({}),
  settings: jsonb("settings").default({}),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// Admin and staff users
export const users = pgTable("users", {
  id: id(),
  businessId: businessId(),
  name: text("name").notNull(),
  email: text("email").notNull(),
  passwordHash: text("password_hash").notNull(),       // argon2id hash
  role: roleEnum("role").notNull(),                    // "super_admin" | "hr_manager" | "team_lead" | "employee"
  managerId: text("manager_id"),                       // nullable team lead / HR owner
  active: boolean("active").notNull().default(true),   // false = deactivated
  lastLoginAt: timestamp("last_login_at"),
  mfaEnabled: boolean("mfa_enabled").notNull().default(false),
  mfaSecretEncrypted: text("mfa_secret_encrypted"),
  mfaRecoveryHashes: jsonb("mfa_recovery_hashes").$type<string[]>().notNull().default([]),
  mfaEnabledAt: timestamp("mfa_enabled_at"),
  mfaRequired: boolean("mfa_required").notNull().default(false),
  mustChangePassword: boolean("must_change_password").notNull().default(false),
  blockedReason: text("blocked_reason"),
  blockedAt: timestamp("blocked_at"),
  blockedByUserId: text("blocked_by_user_id"),
  deletedAt: timestamp("deleted_at"),                  // soft delete; null = live account
  deletedByUserId: text("deleted_by_user_id"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  uniqueIndex("users_email_idx").on(t.email),
  index("users_business_idx").on(t.businessId),
]);

// WhatsApp numbers and Instagram accounts connected to the business
export const channels = pgTable("channels", {
  id: id(),
  businessId: businessId(),
  type: channelTypeEnum("type").notNull(),
  identifier: text("identifier").notNull(),
  encryptedToken: text("encrypted_token"),
  tokenExpiresAt: timestamp("token_expires_at"),
  status: text("status").notNull().default("active"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  uniqueIndex("channels_unique_idx").on(t.businessId, t.type, t.identifier),
]);

// One customer per channel (same person on WA and IG = two customer rows)
export const customers = pgTable("customers", {
  id: id(),
  businessId: businessId(),
  channelId: text("channel_id").notNull(),
  name: text("name"),
  handleOrPhone: text("handle_or_phone").notNull(),
  language: text("language").default("english"),
  notes: text("notes"),
  profilePicUrl: text("profile_pic_url"),
  city: text("city"),
  isFavourite: boolean("is_favourite").notNull().default(false),
  isPriority: boolean("is_priority").notNull().default(false),
  optedOut: boolean("opted_out").notNull().default(false),  // no broadcasts/offers
  optedOutAt: timestamp("opted_out_at"),
  optOutSource: text("opt_out_source"),                // "keyword" | "admin"
  contactTypeOverride: text("contact_type_override"),  // "customer" when manually promoted from lead
  leadStage: leadStageEnum("lead_stage").notNull().default("new"),
  experienceYears: integer("experience_years"),
  experienceLevel: text("experience_level"),           // "Fresher" | "Junior" | "Mid" | "Senior"
  jobPreferences: jsonb("job_preferences").$type<{
    roles?: string[];
    shift?: string;
    locations?: string[];
    expectedCtc?: string;
  }>().default({}),
  skills: jsonb("skills").$type<string[]>().default([]),
  leadCategory: text("lead_category"),
  fitScore: integer("fit_score"),
  resumeUrl: text("resume_url"),
  resumeFileName: text("resume_file_name"),
  resumeMimeType: text("resume_mime_type"),
  resumeSizeBytes: integer("resume_size_bytes"),
  roleApplied: text("role_applied"),
  source: text("source"),
  assignedToUserId: text("assigned_to_user_id"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  uniqueIndex("customers_channel_handle_idx").on(t.channelId, t.handleOrPhone),
  index("customers_business_idx").on(t.businessId),
  index("customers_channel_idx").on(t.channelId),
  index("customers_business_segment_idx").on(t.businessId, t.isFavourite, t.isPriority),
  index("customers_lead_stage_idx").on(t.businessId, t.leadStage),
  index("customers_assigned_user_idx").on(t.assignedToUserId),
]);

// One conversation per customer (ongoing thread)
export const conversations = pgTable("conversations", {
  id: id(),
  businessId: businessId(),
  customerId: text("customer_id").notNull(),
  channelId: text("channel_id").notNull(),
  state: convStateEnum("state").notNull().default("ai_active"),
  tag: convTagEnum("tag"),
  lastCustomerMessageAt: timestamp("last_customer_message_at"),
  windowClosesAt: timestamp("window_closes_at"),       // 24h after lastCustomerMessageAt
  lastMessageAt: timestamp("last_message_at"),         // any direction; inbox sort key
  adminLastReadAt: timestamp("admin_last_read_at"),    // unread = customer message after this
  aiSummary: text("ai_summary"),                       // cached AI conversation summary for hover tooltip
  aiSummaryUpdatedAt: timestamp("ai_summary_updated_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  uniqueIndex("conversations_customer_unique_idx").on(t.customerId),
  index("conversations_business_state_idx").on(t.businessId, t.state),
  index("conversations_customer_idx").on(t.customerId),
  index("conversations_business_last_msg_idx").on(t.businessId, t.lastMessageAt),
]);

// Every message in every conversation
export const messages = pgTable("messages", {
  id: id(),
  conversationId: text("conversation_id").notNull(),
  businessId: businessId(),
  direction: directionEnum("direction").notNull(),
  senderType: senderTypeEnum("sender_type").notNull(),
  senderId: text("sender_id"),                         // user.id for staff/admin, null for AI
  content: text("content"),
  mediaUrls: jsonb("media_urls").default([]),          // stored copies, not Meta CDN
  metaMessageId: text("meta_message_id"),              // unique per channel
  deliveryStatus: deliveryStatusEnum("delivery_status").default("queued"),
  metadata: jsonb("metadata").default({}),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex("messages_meta_id_idx").on(t.metaMessageId),
  index("messages_conversation_idx").on(t.conversationId),
]);

// AI decision for every processed message
export const aiDecisions = pgTable("ai_decisions", {
  id: id(),
  messageId: text("message_id").notNull(),
  conversationId: text("conversation_id").notNull(),
  businessId: businessId(),
  intent: text("intent").notNull(),
  replyDraft: text("reply_draft").notNull(),
  factsUsed: jsonb("facts_used").default([]),
  missingFacts: jsonb("missing_facts").default([]),
  escalate: boolean("escalate").notNull(),
  escalateReason: escalationReasonEnum("escalate_reason"),
  suggestedTag: text("suggested_tag"),
  languageDetected: text("language_detected"),
  sent: boolean("sent").notNull().default(false),
  createdAt: createdAt(),
}, (t) => [
  index("ai_decisions_conversation_idx").on(t.conversationId),
]);

// Open escalations waiting for a human
export const escalations = pgTable("escalations", {
  id: id(),
  businessId: businessId(),
  conversationId: text("conversation_id").notNull(),
  reason: escalationReasonEnum("reason").notNull(),
  assignedToUserId: text("assigned_to_user_id"),       // null = unassigned, any staff can pick up
  assignedByUserId: text("assigned_by_user_id"),       // admin who assigned it
  assignedAt: timestamp("assigned_at"),
  alertedAt: timestamp("alerted_at"),
  remindedAt: timestamp("reminded_at"),
  resolvedAt: timestamp("resolved_at"),
  resolvedByUserId: text("resolved_by_user_id"),       // who resolved it
  createdAt: createdAt(),
}, (t) => [
  index("escalations_business_resolved_idx").on(t.businessId, t.resolvedAt),
  index("escalations_assigned_idx").on(t.assignedToUserId),
  // At most one open escalation per conversation
  uniqueIndex("escalations_open_conversation_idx")
    .on(t.conversationId)
    .where(sql`${t.resolvedAt} IS NULL`),
]);

// Business knowledge base (products, policies, tone examples)
export const knowledgeBase = pgTable("knowledge_base", {
  id: id(),
  businessId: businessId(),
  data: jsonb("data").notNull(),
  updatedByUserId: text("updated_by_user_id"),         // admin who last edited
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  uniqueIndex("kb_business_idx").on(t.businessId),
]);

// Full audit trail of every action
export const auditLog = pgTable("audit_log", {
  id: id(),
  businessId: businessId(),
  actorId: text("actor_id"),                           // user.id, or null for system/AI
  actorType: text("actor_type").notNull(),             // "admin" | "staff" | "ai" | "system"
  action: text("action").notNull(),                    // e.g. "reply_sent", "escalation_assigned"
  conversationId: text("conversation_id"),
  escalationId: text("escalation_id"),
  targetUserId: text("target_user_id"),                // for user management actions
  details: jsonb("details").default({}),
  createdAt: createdAt(),
}, (t) => [
  index("audit_business_created_idx").on(t.businessId, t.createdAt),
  index("audit_actor_idx").on(t.actorId),
]);

// Web Push subscriptions (one per user per browser/device)
export const pushSubscriptions = pgTable("push_subscriptions", {
  id: id(),
  userId: text("user_id").notNull(),
  businessId: businessId(),
  endpoint: text("endpoint").notNull(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex("push_user_endpoint_idx").on(t.userId, t.endpoint),
]);

// Products catalog
export const products = pgTable("products", {
  id: id(),
  businessId: businessId(),
  slug: text("slug").notNull(),
  name: text("name").notNull(),
  description: text("description"),
  sizes: jsonb("sizes").$type<Array<{ name: string; price: number }>>().notNull().default([]),
  leadTimeDays: integer("lead_time_days").notNull().default(3),
  customizable: boolean("customizable").notNull().default(false),
  customOptions: jsonb("custom_options").$type<string[]>().notNull().default([]),
  images: jsonb("images").$type<string[]>().notNull().default([]),
  isActive: boolean("is_active").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  uniqueIndex("products_business_slug_idx").on(t.businessId, t.slug),
  index("products_business_active_idx").on(t.businessId, t.isActive),
]);

// Payments table (manually tracked per order)
export const payments = pgTable("payments", {
  id: id(),
  businessId: businessId(),
  orderId: text("order_id").notNull(),
  kind: paymentKindEnum("kind").notNull(),
  amount: integer("amount").notNull(),
  status: paymentStatusEnum("status").notNull().default("pending"),
  method: text("method").default("UPI"),
  reference: text("reference"),
  note: text("note"),
  paidAt: timestamp("paid_at"),
  recordedByUserId: text("recorded_by_user_id"),
  voidedReason: text("voided_reason"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  index("payments_order_idx").on(t.orderId),
  index("payments_revenue_idx").on(t.businessId, t.status, t.paidAt),
]);

// Ready-made messages admin/staff insert into replies. {variable} placeholders.
export const messageTemplates = pgTable("message_templates", {
  id: id(),
  businessId: businessId(),
  name: text("name").notNull(),
  category: text("category").notNull().default("general"),
  channel: templateChannelEnum("channel").notNull().default("both"),
  body: text("body").notNull(),
  variables: jsonb("variables").$type<string[]>().notNull().default([]),  // derived from body
  isActive: boolean("is_active").notNull().default(true),
  metaTemplateName: text("meta_template_name"),        // approved WhatsApp template name
  metaStatus: metaTemplateStatusEnum("meta_status").notNull().default("not_submitted"),
  createdByUserId: text("created_by_user_id"),
  updatedByUserId: text("updated_by_user_id"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  uniqueIndex("templates_business_name_idx").on(t.businessId, t.name),
  index("templates_business_category_idx").on(t.businessId, t.category),
]);

// Customer orders
export const orders = pgTable("orders", {
  id: text("id").primaryKey().default(sql`(gen_random_uuid())::text`),
  businessId: businessId(),
  customerId: text("customer_id"),
  orderNo: text("order_no").notNull(),
  customerName: text("customer_name").notNull(),
  customerPhone: text("customer_phone"),
  customerEmail: text("customer_email"),
  channel: text("channel").notNull().default("whatsapp"),
  status: orderStatusEnum("status").notNull().default("pending"),
  fulfillmentType: text("fulfillment_type").notNull().default("delivery"), // "pickup" | "delivery"
  invoiceType: text("invoice_type").notNull().default("normal"),         // "gst" | "normal"
  customerGstin: text("customer_gstin"),
  gstRate: integer("gst_rate").notNull().default(0),
  gstAmount: numeric("gst_amount", { precision: 12, scale: 2 }).notNull().default("0"),
  conversationId: text("conversation_id"),
  subtotal: numeric("subtotal", { precision: 12, scale: 2 }).notNull().default("0"),
  deliveryCharge: numeric("delivery_charge", { precision: 12, scale: 2 }).notNull().default("0"),
  discountAmount: numeric("discount_amount", { precision: 12, scale: 2 }).notNull().default("0"),
  totalAmount: numeric("total_amount", { precision: 12, scale: 2 }).notNull().default("0"),
  currency: text("currency").notNull().default("INR"),
  shippingAddress: text("shipping_address"),
  courier: text("courier"),
  trackingId: text("tracking_id"),
  customerNotes: text("customer_notes"),
  internalNotes: text("internal_notes"),
  expectedDeliveryDate: date("expected_delivery_date"),
  productionStartedAt: timestamp("production_started_at"),
  dispatchedAt: timestamp("dispatched_at"),
  deliveredAt: timestamp("delivered_at"),
  isDeleted: boolean("is_deleted").notNull().default(false),
  deletedAt: timestamp("deleted_at"),
  deletedBy: text("deleted_by"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  unique("uq_orders_business_order_no").on(t.businessId, t.orderNo),
  foreignKey({
    name: "orders_customer_id_fkey",
    columns: [t.customerId],
    foreignColumns: [customers.id],
  }),
  foreignKey({
    name: "orders_business_id_fkey",
    columns: [t.businessId],
    foreignColumns: [businesses.id],
  }),
  check("orders_delivery_charge_check", sql`${t.deliveryCharge} >= (0)::numeric`),
  check("orders_discount_amount_check", sql`${t.discountAmount} >= (0)::numeric`),
  check("orders_subtotal_check", sql`${t.subtotal} >= (0)::numeric`),
  check("orders_total_amount_check", sql`${t.totalAmount} >= (0)::numeric`),
  index("idx_orders_business_status").on(t.businessId, t.status).where(sql`${t.isDeleted} = false`),
  index("idx_orders_created_at").on(t.createdAt.desc()).where(sql`${t.isDeleted} = false`),
  index("idx_orders_customer").on(t.customerId).where(sql`${t.isDeleted} = false`),
]);

// Items inside an order
export const orderItems = pgTable("order_items", {
  id: text("id").primaryKey().default(sql`(gen_random_uuid())::text`),
  orderId: text("order_id").notNull(),
  productId: text("product_id"),
  productName: text("product_name").notNull(),
  productDescription: text("product_description"),
  quantity: integer("quantity").notNull().default(1),
  unitPrice: numeric("unit_price", { precision: 12, scale: 2 }).notNull(),
  lineTotal: numeric("line_total", { precision: 12, scale: 2 })
    .generatedAlwaysAs(sql`(((quantity)::numeric * unit_price))`),
  customizations: jsonb("customizations").notNull().default({}),
  isDeleted: boolean("is_deleted").notNull().default(false),
  deletedAt: timestamp("deleted_at"),
  deletedBy: text("deleted_by"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  foreignKey({
    name: "order_items_order_id_fkey",
    columns: [t.orderId],
    foreignColumns: [orders.id],
  }),
  check("order_items_quantity_check", sql`${t.quantity} > 0`),
  check("order_items_unit_price_check", sql`${t.unitPrice} >= (0)::numeric`),
  index("idx_order_items_order").on(t.orderId).where(sql`${t.isDeleted} = false`),
]);

export type BroadcastFilters = {
  city?: string;
  language?: string;
  excludeComplaints?: boolean;
};

// One-to-many WhatsApp template sends to a customer segment
export const broadcasts = pgTable("broadcasts", {
  id: id(),
  businessId: businessId(),
  name: text("name").notNull(),
  templateId: text("template_id").notNull(),
  segment: broadcastSegmentEnum("segment").notNull(),
  filters: jsonb("filters").$type<BroadcastFilters>().notNull().default({}),
  variables: jsonb("variables").$type<Record<string, string>>().notNull().default({}),
  status: broadcastStatusEnum("status").notNull().default("draft"),
  scheduledAt: timestamp("scheduled_at"),
  startedAt: timestamp("started_at"),
  completedAt: timestamp("completed_at"),
  recipientCount: integer("recipient_count").notNull().default(0),
  error: text("error"),
  createdByUserId: text("created_by_user_id"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  index("broadcasts_business_status_idx").on(t.businessId, t.status, t.scheduledAt),
]);

// Audience snapshot of a broadcast: one row per customer, with delivery status
export const broadcastRecipients = pgTable("broadcast_recipients", {
  id: id(),
  businessId: businessId(),
  broadcastId: text("broadcast_id").notNull(),
  customerId: text("customer_id").notNull(),
  conversationId: text("conversation_id"),             // null = customer has no conversation
  messageId: text("message_id"),                       // outbound message row, when a conversation exists
  phone: text("phone").notNull(),
  status: recipientStatusEnum("status").notNull().default("pending"),
  metaMessageId: text("meta_message_id"),
  error: text("error"),
  sentAt: timestamp("sent_at"),
  deliveredAt: timestamp("delivered_at"),
  readAt: timestamp("read_at"),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex("broadcast_recipients_unique_idx").on(t.broadcastId, t.customerId),
  index("broadcast_recipients_status_idx").on(t.broadcastId, t.status),
  index("broadcast_recipients_meta_id_idx").on(t.metaMessageId),
]);

// Instagram comment auto-reply rules
export const igCommentRules = pgTable("ig_comment_rules", {
  id: id(),
  businessId: businessId(),
  name: text("name").notNull(),
  keywords: jsonb("keywords").$type<string[]>().notNull().default([]),
  categories: jsonb("categories").$type<string[]>().notNull().default([]),
  mediaIds: jsonb("media_ids").$type<string[]>().notNull().default([]),
  replyMode: igReplyModeEnum("reply_mode").notNull().default("both"),
  publicReplyText: text("public_reply_text"),
  dmText: text("dm_text"),
  isActive: boolean("is_active").notNull().default(true),
  priority: integer("priority").notNull().default(100),
  createdByUserId: text("created_by_user_id"),
  updatedByUserId: text("updated_by_user_id"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  index("ig_comment_rules_business_active_priority_idx").on(t.businessId, t.isActive, t.priority),
]);

// Instagram comments received via webhook or simulation
export const igComments = pgTable("ig_comments", {
  id: id(),
  businessId: businessId(),
  metaCommentId: text("meta_comment_id").notNull(),
  parentCommentId: text("parent_comment_id"),
  mediaId: text("media_id").notNull(),
  mediaType: text("media_type"),
  mediaPermalink: text("media_permalink"),
  mediaThumbnailUrl: text("media_thumbnail_url"),
  mediaCaption: text("media_caption"),
  commenterIgId: text("commenter_ig_id").notNull(),
  commenterUsername: text("commenter_username"),
  commenterProfilePicUrl: text("commenter_profile_pic_url"),
  text: text("text").notNull(),
  commentedAt: timestamp("commented_at").notNull(),
  category: igCommentCategoryEnum("category"),
  matchedRuleId: text("matched_rule_id"),
  matchedBy: text("matched_by"),
  action: igCommentActionEnum("action").notNull().default("pending"),
  skipReason: text("skip_reason"),
  publicReplyId: text("public_reply_id"),
  publicReplyText: text("public_reply_text"),
  dmMessageId: text("dm_message_id"),
  dmText: text("dm_text"),
  customerId: text("customer_id"),
  conversationId: text("conversation_id"),
  error: text("error"),
  handledByUserId: text("handled_by_user_id"),
  processedAt: timestamp("processed_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  uniqueIndex("ig_comments_business_meta_comment_idx").on(t.businessId, t.metaCommentId),
  index("ig_comments_business_action_created_idx").on(t.businessId, t.action, t.createdAt),
  index("ig_comments_business_media_idx").on(t.businessId, t.mediaId),
  index("ig_comments_business_commenter_media_idx").on(t.businessId, t.commenterIgId, t.mediaId),
]);

// ─── Phase 2 & 3: HR Portal, Attendance & Daily Tasks ─────────────────────────

export const attendanceStatusEnum = pgEnum("attendance_status", [
  "present", "late", "half_day", "absent",
]);

export const taskPriorityEnum = pgEnum("task_priority", [
  "low", "medium", "high", "urgent",
]);

export const taskStatusEnum = pgEnum("task_status", [
  "pending", "in_progress", "completed", "overdue",
]);

export const employeeLoginHistory = pgTable("employee_login_history", {
  id: id(),
  userId: text("user_id").notNull(),
  businessId: businessId(),
  loginAt: timestamp("login_at").notNull().defaultNow(),
  logoutAt: timestamp("logout_at"),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  createdAt: createdAt(),
}, (t) => [
  index("login_history_business_login_idx").on(t.businessId, t.loginAt),
  index("login_history_user_idx").on(t.userId),
]);

export const attendanceRecords = pgTable("attendance_records", {
  id: id(),
  userId: text("user_id").notNull(),
  businessId: businessId(),
  workDate: date("work_date").notNull(),
  checkInAt: timestamp("check_in_at"),
  checkOutAt: timestamp("check_out_at"),
  totalHours: numeric("total_hours", { precision: 5, scale: 2 }),
  status: attendanceStatusEnum("status").notNull().default("present"),
  breakMinutes: integer("break_minutes").notNull().default(0),
  notes: text("notes"),
  source: text("source").default("manual"),             // 'manual' | 'login'
  lateByMinutes: integer("late_by_minutes"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  uniqueIndex("attendance_user_date_idx").on(t.userId, t.workDate),
  index("attendance_business_date_idx").on(t.businessId, t.workDate),
]);

// ─── Employee profiles, login tracker, presence ──────────────────────────────

export const employeeProfiles = pgTable("employee_profiles", {
  id: id(),
  businessId: businessId(),
  userId: text("user_id").notNull(),
  employeeCode: text("employee_code"),
  phone: text("phone"),
  dateOfBirth: date("date_of_birth"),                   // YYYY-MM-DD
  gender: text("gender"),                               // male | female | other | prefer_not
  addressLine: text("address_line"),
  city: text("city"),
  state: text("state"),
  pincode: text("pincode"),
  emergencyContactName: text("emergency_contact_name"),
  emergencyContactPhone: text("emergency_contact_phone"),
  emergencyContactRelation: text("emergency_contact_relation"),
  designation: text("designation"),
  department: text("department"),
  joiningDate: date("joining_date"),                    // YYYY-MM-DD
  photoUrl: text("photo_url"),
  // Optional extras (never part of the required-fields completion list)
  alternatePhone: text("alternate_phone"),
  personalEmail: text("personal_email"),
  bloodGroup: text("blood_group"),
  maritalStatus: text("marital_status"),
  qualification: text("qualification"),
  yearsOfExperience: integer("years_of_experience"),
  employmentType: text("employment_type"),              // full_time | part_time | intern | contract
  workLocation: text("work_location"),
  skills: text("skills"),
  linkedinUrl: text("linkedin_url"),
  previousEmployer: text("previous_employer"),
  noticePeriodDays: integer("notice_period_days"),
  profileCompletedAt: timestamp("profile_completed_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  uniqueIndex("employee_profiles_user_idx").on(t.userId),
  index("employee_profiles_business_idx").on(t.businessId),
]);

// One row per POST /auth/login and /auth/2fa/verify attempt (never passwords/codes)
export const loginEvents = pgTable("login_events", {
  id: id(),
  businessId: businessId(),
  userId: text("user_id"),
  emailAttempted: text("email_attempted"),
  success: boolean("success").notNull(),
  failureReason: text("failure_reason"),   // invalid_credentials | deactivated | mfa_failed | mfa_required | rate_limited | null
  mfaUsed: boolean("mfa_used").notNull().default(false),
  ip: text("ip"),
  userAgent: text("user_agent"),
  deviceLabel: text("device_label"),
  createdAt: createdAt(),
}, (t) => [
  index("login_events_business_created_idx").on(t.businessId, t.createdAt),
  index("login_events_user_idx").on(t.userId),
]);

// Current presence per user (status is derived server-side from timestamps)
export const userPresence = pgTable("user_presence", {
  userId: text("user_id").primaryKey(),
  businessId: businessId(),
  lastHeartbeatAt: timestamp("last_heartbeat_at"),
  lastActivityAt: timestamp("last_activity_at"),
  currentStatus: text("current_status").notNull().default("offline"),  // online | idle | offline
  statusSince: timestamp("status_since"),
  manualStatus: text("manual_status"),                                 // available | busy | dnd | brb | away | offline | null
  statusMessage: text("status_message"),
  manualStatusExpiresAt: timestamp("manual_status_expires_at"),
  manualStatusSetAt: timestamp("manual_status_set_at"),
}, (t) => [
  index("user_presence_business_idx").on(t.businessId),
]);

export const presenceSessions = pgTable("presence_sessions", {
  id: id(),
  businessId: businessId(),
  userId: text("user_id").notNull(),
  status: text("status").notNull(),                     // online | idle
  startedAt: timestamp("started_at").notNull().defaultNow(),
  endedAt: timestamp("ended_at"),
}, (t) => [
  index("presence_sessions_business_started_idx").on(t.businessId, t.startedAt),
  index("presence_sessions_user_idx").on(t.userId),
]);

// ─── Teams & Kanban Task System ──────────────────────────────────────────────

export const teams = pgTable("teams", {
  id: id(),
  businessId: businessId(),
  name: text("name").notNull(),
  description: text("description"),
  leadUserId: text("lead_user_id").notNull(),
  color: text("color").notNull().default("#0EA5E9"),
  active: boolean("active").notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  uniqueIndex("teams_business_name_idx").on(t.businessId, t.name),
  index("teams_lead_idx").on(t.leadUserId),
]);

export const teamMembers = pgTable("team_members", {
  id: id(),
  teamId: text("team_id").notNull(),
  userId: text("user_id").notNull(),
  businessId: businessId(),
  joinedAt: timestamp("joined_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("team_members_team_user_idx").on(t.teamId, t.userId),
  index("team_members_team_idx").on(t.teamId),
  index("team_members_user_idx").on(t.userId),
]);

export const taskBoards = pgTable("task_boards", {
  id: id(),
  businessId: businessId(),
  teamId: text("team_id"),
  name: text("name").notNull(),
  isDefault: boolean("is_default").notNull().default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  index("task_boards_business_team_idx").on(t.businessId, t.teamId),
]);

export const taskColumns = pgTable("task_columns", {
  id: id(),
  boardId: text("board_id").notNull(),
  businessId: businessId(),
  name: text("name").notNull(),
  key: text("key").notNull(),
  position: integer("position").notNull().default(0),
  wipLimit: integer("wip_limit"),
  isDone: boolean("is_done").notNull().default(false),
  color: text("color").notNull().default("#64748B"),
  createdAt: createdAt(),
}, (t) => [
  index("task_columns_board_pos_idx").on(t.boardId, t.position),
]);

export const dailyTasks = pgTable("daily_tasks", {
  id: id(),
  businessId: businessId(),
  boardId: text("board_id"),
  columnId: text("column_id"),
  position: text("position").notNull().default("a0"),
  teamId: text("team_id"),
  title: text("title").notNull(),
  description: text("description"),
  assignedToUserId: text("assigned_to_user_id"),
  assignedByUserId: text("assigned_by_user_id").notNull(),
  reporterId: text("reporter_id"),
  leadId: text("lead_id"),
  parentTaskId: text("parent_task_id"),
  priority: taskPriorityEnum("priority").notNull().default("medium"),
  labels: jsonb("labels").$type<string[]>().notNull().default([]),
  taskDate: date("task_date").notNull(),
  startDate: date("start_date"),
  dueAt: timestamp("due_at"),
  estimateMinutes: integer("estimate_minutes"),
  status: taskStatusEnum("status").notNull().default("pending"),
  isOverdue: boolean("is_overdue").notNull().default(false),
  completedAt: timestamp("completed_at"),
  archivedAt: timestamp("archived_at"),
  remarks: text("remarks"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  index("daily_tasks_business_date_idx").on(t.businessId, t.taskDate),
  index("daily_tasks_assignee_status_idx").on(t.assignedToUserId, t.status),
  index("daily_tasks_board_col_pos_idx").on(t.businessId, t.boardId, t.columnId, t.position),
  index("daily_tasks_assignee_col_idx").on(t.assignedToUserId, t.columnId),
  index("daily_tasks_team_due_idx").on(t.teamId, t.dueAt),
  index("daily_tasks_business_archived_idx").on(t.businessId, t.archivedAt),
]);

export const taskComments = pgTable("task_comments", {
  id: id(),
  taskId: text("task_id").notNull(),
  businessId: businessId(),
  userId: text("user_id").notNull(),
  body: text("body").notNull(),
  createdAt: createdAt(),
}, (t) => [
  index("task_comments_task_created_idx").on(t.taskId, t.createdAt),
]);

export const taskChecklistItems = pgTable("task_checklist_items", {
  id: id(),
  taskId: text("task_id").notNull(),
  businessId: businessId(),
  text: text("text").notNull(),
  done: boolean("done").notNull().default(false),
  position: integer("position").notNull().default(0),
  createdAt: createdAt(),
}, (t) => [
  index("task_checklist_task_pos_idx").on(t.taskId, t.position),
]);

export const taskActivity = pgTable("task_activity", {
  id: id(),
  taskId: text("task_id").notNull(),
  businessId: businessId(),
  actorId: text("actor_id"),
  action: text("action").notNull(),
  fromJson: jsonb("from_json").$type<Record<string, unknown>>(),
  toJson: jsonb("to_json").$type<Record<string, unknown>>(),
  createdAt: createdAt(),
}, (t) => [
  index("task_activity_task_created_idx").on(t.taskId, t.createdAt),
]);

export const taskAttachments = pgTable("task_attachments", {
  id: id(),
  taskId: text("task_id").notNull(),
  businessId: businessId(),
  name: text("name").notNull(),
  url: text("url").notNull(),
  createdByUserId: text("created_by_user_id"),
  createdAt: createdAt(),
}, (t) => [
  index("task_attachments_task_idx").on(t.taskId),
]);

// ─── Recruitment Interviews ──────────────────────────────────────────────────

export const interviewModeEnum = pgEnum("interview_mode", ["online", "onsite"]);
export const interviewStatusEnum = pgEnum("interview_status", [
  "scheduled", "rescheduled", "completed", "cancelled",
]);

export const interviews = pgTable("interviews", {
  id: id(),
  businessId: businessId(),
  customerId: text("customer_id").notNull(),
  conversationId: text("conversation_id"),
  scheduledAt: timestamp("scheduled_at").notNull(),
  durationMinutes: integer("duration_minutes").notNull().default(30),
  mode: interviewModeEnum("mode").notNull().default("online"),
  locationOrLink: text("location_or_link"),
  interviewerUserId: text("interviewer_user_id"),
  roleApplied: text("role_applied"),
  status: interviewStatusEnum("status").notNull().default("scheduled"),
  notes: text("notes"),
  cancelReason: text("cancel_reason"),
  confirmationSentAt: timestamp("confirmation_sent_at"),
  createdByUserId: text("created_by_user_id"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  index("interviews_business_idx").on(t.businessId),
  index("interviews_customer_idx").on(t.customerId),
  index("interviews_business_scheduled_idx").on(t.businessId, t.status, t.scheduledAt),
  index("interviews_interviewer_idx").on(t.interviewerUserId),
]);


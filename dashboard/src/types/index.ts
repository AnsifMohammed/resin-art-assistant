/**
 * Shared dashboard types.
 *
 * Entity shapes mirror backend/src/db/schema.ts (Drizzle returns camelCase keys).
 * Timestamps arrive over JSON as ISO-8601 strings.
 * Request/response envelopes are documented in docs/contracts.md (kept in sync with
 * backend/src/routes).
 */

export type ISODateString = string;

// ─── Enums (mirror pgEnum values in schema.ts) ───────────────────────────────

export const ROLES = ["super_admin", "hr_manager", "team_lead", "employee"] as const;
export type Role = (typeof ROLES)[number];

export const LEAD_STAGES = [
  "new",
  "screened",
  "shortlisted",
  "interview",
  "placed",
  "rejected",
] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];

export const CHANNEL_TYPES = ["instagram", "whatsapp"] as const;
export type ChannelType = (typeof CHANNEL_TYPES)[number];

export const CONV_STATES = ["ai_active", "escalated", "owner_handling", "paused"] as const;
export type ConvState = (typeof CONV_STATES)[number];

export const CONV_TAGS = [
  "new_enquiry",
  "screening",
  "interview_scheduled",
  "offer_sent",
  "follow_up",
] as const;
export type ConvTag = (typeof CONV_TAGS)[number];

export type Direction = "inbound" | "outbound";

export const SENDER_TYPES = ["customer", "ai", "owner", "staff", "system"] as const;
export type SenderType = (typeof SENDER_TYPES)[number];

export type DeliveryStatus = "queued" | "sent" | "delivered" | "read" | "failed";

export const ESCALATION_REASONS = [
  "intent_complaint",
  "intent_refund",
  "intent_unknown",
  "missing_facts",
  "always_escalate_phrase",
  "payment_claim",
  "unapproved_intent",
  "parse_error",
  "manual",
  "intent_off_topic",
  "intent_payment",
  "window_closed",
] as const;
export type EscalationReason = (typeof ESCALATION_REASONS)[number];

export type AiIntent =
  | "price"
  | "delivery"
  | "care"
  | "custom_order"
  | "payment"
  | "complaint"
  | "refund"
  | "unknown"
  | "off_topic"
  | "greeting"
  | "product_info"
  | "business_info";

export type LanguageDetected = "english" | "malayalam" | "manglish";

export type ActorType = "admin" | "staff" | "ai" | "system";

export const DEFAULT_TEMPLATE_CATEGORIES = [
  "screening",
  "interview",
  "offer",
  "rejection",
  "follow_up",
  "general",
  "attendance",
  "task",
] as const;
export const TEMPLATE_CATEGORIES = DEFAULT_TEMPLATE_CATEGORIES;
export type TemplateCategory = string;

export const TEMPLATE_CHANNELS = ["whatsapp", "instagram", "both"] as const;
export type TemplateChannel = (typeof TEMPLATE_CHANNELS)[number];

export const META_TEMPLATE_STATUSES = ["not_submitted", "pending", "approved", "rejected"] as const;
export type MetaTemplateStatus = (typeof META_TEMPLATE_STATUSES)[number];

// ─── Errors ──────────────────────────────────────────────────────────────────

/** Every backend error body: { error, code } (+ details on validation errors). */
export interface ApiErrorBody {
  error: string;
  code: string;
  details?: Array<{ path: string; message: string }>;
}

// ─── Pagination ──────────────────────────────────────────────────────────────

export interface Pagination {
  page: number;
  limit: number;
  total: number;
}

export interface PageParams {
  page?: number;
  limit?: number;
}

// ─── Health ──────────────────────────────────────────────────────────────────

export interface HealthResponse {
  ok: true;
  mode: "demo" | "live";
  timestamp: ISODateString;
}

// ─── Auth ────────────────────────────────────────────────────────────────────

/** JWT payload (backend/src/middleware/authenticate.ts). */
export interface JwtPayload {
  sub: string;
  businessId: string;
  role: Role;
  name: string;
}

/** The signed-in user (POST /auth/login and GET /auth/me both include email). */
export interface AuthUser {
  id: string;
  name: string;
  role: Role;
  businessId: string;
  email?: string;
  /** Employee-track flags from POST /auth/login and GET /auth/me (absent on the decoded-JWT fallback). */
  profileCompleted?: boolean;
  mfaEnabled?: boolean;
  /** Derived server-side: 2FA required for this user but not yet enabled. */
  mustSetupMfa?: boolean;
}

export interface LoginRequest {
  email: string;
  password: string;
}

export interface LoginResponse {
  token: string;
  user: AuthUser & { email: string };
}

/** POST /auth/login for a user with 2FA enabled: no session token yet. */
export interface MfaChallengeResponse {
  mfaRequired: true;
  challengeToken: string;
}

export type LoginResult = LoginResponse | MfaChallengeResponse;

/** POST /auth/2fa/verify */
export interface MfaVerifyRequest {
  challengeToken: string;
  code?: string;
  recoveryCode?: string;
}

export interface MeResponse {
  user: AuthUser & { email: string };
}

export interface OkResponse {
  ok: true;
}

// ─── Entities ────────────────────────────────────────────────────────────────

/** users row minus passwordHash (never exposed). */
export interface User {
  id: string;
  businessId: string;
  name: string;
  email: string;
  role: Role;
  active: boolean;
  lastLoginAt: ISODateString | null;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

/** channels row minus encryptedToken. */
export interface Channel {
  id: string;
  businessId: string;
  type: ChannelType;
  identifier: string;
  tokenExpiresAt: ISODateString | null;
  status: string; // "active" by default
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface Customer {
  id: string;
  businessId: string;
  channelId: string;
  name: string | null;
  handleOrPhone: string;
  profilePicUrl: string | null;
  language: string | null;
  notes: string | null;
  city?: string | null;
  isFavourite?: boolean;
  isPriority?: boolean;
  optedOut?: boolean;
  optedOutAt?: ISODateString | null;
  optOutSource?: "keyword" | "admin" | null;
  leadStage?: LeadStage;
  experienceYears?: number | null;
  experienceLevel?: string | null;
  jobPreferences?: {
    roles?: string[];
    shift?: string;
    locations?: string[];
    expectedCtc?: string;
  };
  skills?: string[];
  leadCategory?: string | null;
  fitScore?: number | null;
  resumeUrl?: string | null;
  resumeFileName?: string | null;
  resumeMimeType?: string | null;
  resumeSizeBytes?: number | null;
  roleApplied?: string | null;
  source?: string | null;
  assignedToUserId?: string | null;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface Conversation {
  id: string;
  businessId: string;
  customerId: string;
  channelId: string;
  state: ConvState;
  tag: ConvTag | null;
  lastCustomerMessageAt: ISODateString | null;
  windowClosesAt: ISODateString | null;
  /** Set on every stored message (customer, AI, human reply, echo). */
  lastMessageAt: ISODateString | null;
  /** Last time an admin opened the thread (POST /conversations/:id/read). */
  adminLastReadAt: ISODateString | null;
  aiSummary?: string | null;
  aiSummaryUpdatedAt?: ISODateString | null;
  ordersCount?: number;
  contactType?: "customer" | "lead";
  needsFollowUp?: boolean;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

/** Summary of the AI decision linked to the last customer message of a batch (admin only). */
export interface AiDecisionSummary {
  intent: AiIntent | string;
  escalate: boolean;
  escalateReason: EscalationReason | string | null;
  factsUsed: string[];
  missingFacts: string[];
  languageDetected: LanguageDetected | string | null;
  suggestedTag: ConvTag | string | null;
  sent: boolean;
  createdAt: ISODateString;
}

export interface Message {
  id: string;
  conversationId: string;
  businessId: string;
  direction: Direction;
  senderType: SenderType;
  senderId: string | null;
  content: string | null;
  mediaUrls: string[];
  metaMessageId: string | null;
  deliveryStatus: DeliveryStatus | null;
  metadata: Record<string, unknown>;
  createdAt: ISODateString;
  /** Admin only: present on inbound customer messages the AI decided on. */
  aiDecision?: AiDecisionSummary;
}

export interface AiDecisionRecord {
  id: string;
  messageId: string;
  conversationId: string;
  businessId: string;
  intent: AiIntent | string;
  replyDraft: string;
  factsUsed: string[];
  missingFacts: string[];
  escalate: boolean;
  escalateReason: EscalationReason | null;
  suggestedTag: ConvTag | null;
  languageDetected: LanguageDetected | null;
  sent: boolean;
  createdAt: ISODateString;
}

export interface MessageTemplate {
  id: string;
  name: string;
  category: TemplateCategory;
  channel: TemplateChannel;
  body: string;
  /** Computed server-side from body: unique {variable} names, first-seen order. */
  variables: string[];
  isActive: boolean;
  /** Approved WhatsApp template name (lowercase_underscore). Needed to message after 24h. */
  metaTemplateName: string | null;
  metaStatus: MetaTemplateStatus;
  createdByUserId: string | null;
  updatedByUserId: string | null;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface Escalation {
  id: string;
  businessId: string;
  conversationId: string;
  reason: EscalationReason;
  assignedToUserId: string | null;
  assignedByUserId: string | null;
  assignedAt: ISODateString | null;
  alertedAt: ISODateString | null;
  remindedAt: ISODateString | null;
  resolvedAt: ISODateString | null;
  resolvedByUserId: string | null;
  createdAt: ISODateString;
}

export interface AuditLogEntry {
  id: string;
  businessId: string;
  actorId: string | null;
  actorType: ActorType;
  action: string; // e.g. "reply_sent", "escalation_assigned", "auto_reply_sent"
  conversationId: string | null;
  escalationId: string | null;
  targetUserId: string | null;
  details: Record<string, unknown>;
  createdAt: ISODateString;
  /** Joined from users for display; null for ai/system. */
  actorName?: string | null;
}

/** Small user reference used in joined responses. */
export interface UserRef {
  id: string;
  name: string;
}

export interface CustomerRef {
  id: string;
  name: string | null;
  handleOrPhone: string;
}

export interface MessagePreview {
  content: string | null;
  senderType: SenderType;
  createdAt: ISODateString;
}

// ─── Conversations ────────────────────────────────────────────────

export interface ConversationListParams extends PageParams {
  state?: ConvState;
  tag?: ConvTag;
  channel?: ChannelType;
  type?: "all" | "customer" | "lead" | "follow_up";
  /** Case-insensitive substring of customer name, handle/phone or last message (max 100). */
  search?: string;
  /** "true" = unread only. */
  unread?: "true" | "false";
  /** "true" = candidates assigned to current user only. */
  mine?: "true" | "false";
}

export interface ConversationListItem extends Conversation {
  customer: CustomerRef;
  channelType: ChannelType;
  lastMessage: MessagePreview | null;
  /** Open (unresolved) escalation, if any. */
  openEscalation: Pick<Escalation, "id" | "reason" | "assignedToUserId" | "createdAt"> | null;
  /** Customer wrote after the admin last opened the thread. */
  unread: boolean;
}

export interface ConversationListResponse {
  conversations: ConversationListItem[];
  pagination: Pagination;
}

export interface ConversationDetail extends Conversation {
  customer: Customer;
  channelType: ChannelType;
  /** Oldest first. */
  messages: Message[];
  openEscalation: (Escalation & { assignedTo: UserRef | null }) | null;
}

export interface ConversationDetailResponse {
  conversation: ConversationDetail;
}

/** Body is text with optional media, media without text, or an approved template. */
export type ReplyRequest =
  | { text?: string | undefined; mediaUrls?: string[] | undefined }
  | { templateId: string; variables?: Record<string, string> };

export interface SendCatalogueRequest {
  productIds: string[];
  customNote?: string | undefined;
}

export interface CatalogueSharedProduct {
  id: string;
  slug: string;
  name: string;
  price: string;
  imageUrl?: string;
  leadTime: number;
  description?: string;
}

export interface ReplyResponse {
  message: Message;
  conversation: Pick<Conversation, "id" | "state">;
}

export interface ConversationStateResponse {
  conversation: Pick<Conversation, "id" | "state" | "tag">;
}

export interface ResolveResponse {
  conversation: Pick<Conversation, "id" | "state">;
  escalation: Escalation | null;
}

export interface ConversationOrderItem {
  productName: string;
  quantity: number;
}

export interface ConversationOrder {
  id: string;
  orderNo: string;
  status: OrderStatus;
  totalAmount: number;
  createdAt: ISODateString;
  expectedDeliveryDate: string | null;
  items: ConversationOrderItem[];
}

export interface ConversationOrdersResponse {
  orders: ConversationOrder[];
}

// ─── Message templates ─────────────────────────────────────────────

export interface TemplateListParams {
  category?: TemplateCategory;
  /** whatsapp | instagram → that channel's templates plus "both". */
  channel?: ChannelType;
  /** Default "all". Staff always get active only. */
  active?: "true" | "false" | "all";
}

export interface TemplateListResponse {
  templates: MessageTemplate[];
}

export interface TemplateResponse {
  template: MessageTemplate;
}

export interface CreateTemplateRequest {
  name: string;
  category: TemplateCategory;
  channel?: TemplateChannel;
  body: string;
  isActive?: boolean;
  metaTemplateName?: string | null;
  metaStatus?: MetaTemplateStatus;
}

export type UpdateTemplateRequest = Partial<CreateTemplateRequest>;

// ─── Escalations ──────────────────────────────────────────────────

export interface EscalationListParams {
  /** Omitted = open only. Staff always get open only. */
  resolved?: boolean | undefined;
  from?: string | undefined;
  to?: string | undefined;
}

export interface EscalationListItem extends Escalation {
  assignedTo: UserRef | null;
  conversation: Pick<Conversation, "id" | "state" | "tag" | "windowClosesAt" | "lastCustomerMessageAt"> & {
    channelType: ChannelType;
    customer: CustomerRef;
    lastMessage: MessagePreview | null;
  };
}

export interface EscalationListResponse {
  escalations: EscalationListItem[];
}

export interface AssignRequest {
  /** Staff user id. null = unassign (back to the shared queue). */
  userId: string | null;
}

export interface AssignResponse {
  escalation: Escalation & { assignedTo: UserRef | null };
}

// ─── Users (admin only) ────────────────────────────────────────────

/** GET/POST/PATCH /users shape (never includes passwordHash). */
export type StaffUser = Pick<User, "id" | "name" | "email" | "role" | "active" | "lastLoginAt" | "createdAt"> & {
  managerId?: string | null;
  teams?: Array<{ id: string; name: string; color: string }>;
  /** Employee track (HR+ list): 0-100, 2FA enabled / required flags. */
  profileCompletion?: number;
  mfaEnabled?: boolean;
  mfaRequired?: boolean;
  /** Set when an HR user blocked the account. */
  blockedReason?: string | null;
  blockedAt?: ISODateString | null;
};

export interface UserListResponse {
  users: StaffUser[];
}

export interface CreateUserRequest {
  name: string;
  email: string;
  password: string;
  role?: "hr_manager" | "team_lead" | "employee";
  teamIds?: string[];
}

export interface UpdateUserRequest {
  active: boolean;
  /** Optional reason stored when blocking (max 300). */
  reason?: string | undefined;
}

export interface DeleteUserRequest {
  /** Must equal the user's email. */
  confirmEmail: string;
}

export interface EmailSendStatus {
  sent: boolean;
  reason?: string | undefined;
  error?: string | undefined;
}

export interface UserResponse {
  user: StaffUser;
  emailStatus?: EmailSendStatus | undefined;
}

export interface ResendCredentialsResponse {
  ok: true;
  emailStatus: EmailSendStatus;
  temporaryPassword?: string | undefined;
}

// ─── Settings (admin only) ─────────────────────────────────────────

export type ChannelStatus = Pick<Channel, "id" | "type" | "identifier" | "status" | "tokenExpiresAt">;

export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

export interface BusinessHoursSettings {
  enabled: boolean;
  /** "HH:mm" (IST) */
  open: string;
  /** "HH:mm" (IST) */
  close: string;
  days: Weekday[];
}

export interface AwayMessageSettings {
  enabled: boolean;
  text: string;
}

export type WindowAlertThresholdMinutes = 60 | 120 | 240;

export interface WindowAlertSettings {
  enabled: boolean;
  thresholdMinutes: WindowAlertThresholdMinutes;
  target: "push" | "whatsapp";
}

export interface SettingsResponse {
  paused: boolean;
  channels: ChannelStatus[];
  /** Optional so the page still renders against an older backend. */
  businessHours?: BusinessHoursSettings;
  awayMessage?: AwayMessageSettings;
  windowAlerts?: WindowAlertSettings;
}

/** PATCH /settings (partial) → full SettingsResponse. */
export interface SettingsPatchRequest {
  businessHours?: BusinessHoursSettings;
  awayMessage?: AwayMessageSettings;
  windowAlerts?: WindowAlertSettings;
}

export interface PauseRequest {
  paused: boolean;
}

export interface PauseResponse {
  ok: true;
  paused: boolean;
}

// ─── Knowledge base (admin only) ───────────────────────────────────

export interface KbProduct {
  id: string;
  name: string;
  price: number;
  sizes?: string[];
  lead_time_days: number;
  customizable: boolean;
  custom_options?: string[];
}

export interface KbDeliveryZone {
  area: string;
  days?: string;
  charge?: number;
  available?: boolean;
}

export interface KbToneExample {
  customer: string;
  reply: string;
}

/** Shape of docs/knowledge-base.json (snake_case: stored verbatim in jsonb). */
export interface KbJobOpening {
  id: string;
  title: string;
  category?: string;
  experience_required?: string;
  skills: string[];
  locations: string[];
  shift?: string;
  ctc_range?: string;
  openings?: number;
  status?: "open" | "paused" | "closed";
  [key: string]: unknown;
}

export interface KbFaq {
  q: string;
  a: string;
}

export interface KnowledgeBaseData {
  business_name: string;
  tagline?: string;
  location?: string;
  working_hours?: string;
  job_openings?: KbJobOpening[];
  services?: string[];
  faqs?: KbFaq[];
  policies: {
    screening?: string;
    candidate_fee?: string;
    resume_format?: string;
    interview_mode?: string;
    [key: string]: string | undefined;
  };
  tone_examples: KbToneExample[];
  escalate_always?: string[];
  // Legacy optional fields preserved if present in DB
  products?: KbProduct[];
  custom_orders?: Record<string, unknown>;
  delivery?: Record<string, unknown>;
  payment?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface KnowledgeBaseResponse {
  data: KnowledgeBaseData;
  updatedAt: ISODateString;
  updatedByUserId: string | null;
}

export interface KnowledgeBasePutRequest {
  data: KnowledgeBaseData;
}

// ─── Analytics (admin only) ────────────────────────────────────────

export interface AnalyticsParams {
  from?: ISODateString | undefined;
  to?: ISODateString | undefined;
  channel?: "whatsapp" | "instagram" | undefined;
}

export interface AnalyticsPersonMessageItem {
  customerId: string;
  name: string;
  handleOrPhone: string;
  channelType: "whatsapp" | "instagram";
  inbound: number;
  outbound: number;
  total: number;
  ordersCount?: number;
  contactType?: "customer" | "lead" | "placed";
  replied?: boolean;
}

export interface AnalyticsPeopleSummary {
  messaged: number;
  replied: number;
  leads: number;
  customers: number;
  prevMessaged?: number;
  prevReplied?: number;
}

export interface AnalyticsResponse {
  from: ISODateString;
  to: ISODateString;
  messages: {
    total: number;
    inbound: number;
    outbound: number;
    uniquePeople?: number;
    perPerson?: number;
    inboundPerPerson?: number;
    outboundPerPerson?: number;
  };
  messagesPerPerson?: number;
  uniquePeople?: number;
  peopleSummary?: AnalyticsPeopleSummary;
  byPerson?: AnalyticsPersonMessageItem[];
  autoReplies: number;
  escalations: number;
  /** 0..1 = autoReplies / (autoReplies + escalations). */
  autoReplyRate: number;
  /** 0..1 = escalations / (autoReplies + escalations). */
  escalationRate: number;
  /** Mean seconds from escalation created to resolved. null if nothing was resolved in range. */
  avgResponseTimeSeconds: number | null;
  byChannel?: Record<ChannelType, { inbound: number; outbound: number }>;
  byReason?: Partial<Record<EscalationReason, number>>;

  /* Extended fields. Optional so the page shows empty states against an older backend. */
  /** Every day in range, zero-filled, date = "YYYY-MM-DD" (IST). */
  messagesDaily?: AnalyticsDailyMessages[];
  revenue?: {
    total: number;
    previous: number;
    /** Every day in range, zero-filled, date = "YYYY-MM-DD" (IST). */
    daily: AnalyticsDailyRevenue[];
  };
  orders?: {
    total?: number;
    previousTotal?: number;
    confirmed: number;
    previousConfirmed: number;
    pending: number;
  };
  channels?: Record<ChannelType, AnalyticsChannelStats>;
  /** All products sold in range, revenue desc. */
  topProducts?: AnalyticsTopProduct[];
  attention?: AnalyticsAttention;
  trends?: Partial<Record<AnalyticsTrendKey, AnalyticsTrend>>;
  repliesBySender?: Record<"ai" | "owner" | "staff" | "system", number>;
  /** Per-person replies and average response time (owner + staff), replies desc. */
  staffPerformance?: StaffPerformanceItem[];
  delivery?: { failed: number; read: number };
  /** Recruitment CRM metrics (Knowvya). */
  leadPipeline?: Array<{ stage: string; count: number }>;
  workforce?: { totalActive: number; checkedIn: number; checkedOut: number; absent: number };
  taskSummary?: { total: number; completed: number; overdue: number; completionRate: number };
  leads?: { newInPeriod: number; placed: number; prevNewInPeriod: number };
  /** Employee-track live workforce block (absent on older backends). */
  workforceLive?: import("./workforce.ts").WorkforceLive;
}

export interface StaffPerformanceItem {
  userId: string;
  name: string;
  role: "admin" | "staff";
  repliesCount: number;
  avgResponseSeconds: number | null;
}

export interface AnalyticsDailyMessages {
  date: string;
  inbound: number;
  outbound: number;
  people?: number;
  repliedPeople?: number;
  perPerson?: number;
}

export interface AnalyticsDailyRevenue {
  date: string;
  revenue: number;
  orders: number;
}

export interface AnalyticsChannelStats {
  messages: number;
  revenue: number;
  orders: number;
}

export interface AnalyticsTopProduct {
  productId: string | null;
  name: string;
  imageUrl: string | null;
  units: number;
  revenue: number;
}

export interface AnalyticsAttention {
  openEscalations: number;
  oldestOpenEscalationAt?: ISODateString | null;
  windowsClosingSoon: number;
  pendingOrders?: number;
  unpaidBalance?: number;
}

export type AnalyticsTrendKey = "revenue" | "orders" | "messages" | "autoReplyRate" | "avgResponseTimeSeconds" | "leads";

export interface AnalyticsTrend {
  current: number;
  previous: number;
  /** null when the previous period is 0 (no meaningful % change). */
  changePct: number | null;
}

// ─── Audit log (admin only) ────────────────────────────────────────

export interface AuditLogParams extends PageParams {
  actorId?: string | undefined;
  action?: string | undefined;
  actorType?: ActorType | undefined;
  /** Matches actions starting with this prefix, e.g. "order_". */
  actionPrefix?: string | undefined;
}

export interface AuditLogResponse {
  entries: AuditLogEntry[];
  pagination: Pagination;
}

// ─── Push ────────────────────────────────────────────────────────────────────

/** POST /push/subscribe body = PushSubscription.toJSON(). */
export interface PushSubscribeRequest {
  endpoint: string;
  expirationTime?: number | null;
  keys: { p256dh: string; auth: string };
}

// ─── Simulate (exists, demo only) ────────────────────────────────────────────

export interface SimulateRequest {
  customerName: string;
  channel: ChannelType;
  text: string;
  imageUrl?: string;
}

/** 202 Accepted: the AI runs asynchronously after a 10s batching window. */
export interface SimulateResponse {
  ok: true;
  messageId: string | null;
  conversationId: string;
  state: ConvState;
  /**
   * "queued" = new job, "batched" = merged into a pending job, "inline" = in-process fallback,
   * "skipped" = STOP/START keyword (see optAction); the AI was not queued.
   */
  queued: "queued" | "batched" | "inline" | "skipped";
  optAction?: "opt_out" | "opt_in" | null;
  /** Always null now; the decision arrives later via realtime events / GET /conversations/:id. */
  decision: null;
}

// ─── Real-time events ─────────────────────────────────────────────

export interface ConversationUpdatedEvent {
  conversationId: string;
  state: ConvState;
  tag: ConvTag | null;
}

export interface EscalationNewEvent {
  escalationId: string;
  conversationId: string;
  reason: EscalationReason;
  customerName: string;
}

export interface EscalationAssignedEvent {
  escalationId: string;
  conversationId: string;
  assignedToUserId: string | null;
}

export interface MessageNewEvent {
  conversationId: string;
  message: Message;
}

/** Admin only: automation was paused/resumed (by this or another admin session). */
export interface SettingsUpdatedEvent {
  paused: boolean;
}

/** Admin only: a customer's profile/flags/opt-out changed (PATCH /customers/:id, STOP/START keyword). */
export interface CustomerUpdatedEvent {
  customerId: string;
}

/** Admin only: a broadcast changed status or made sending/receipt progress. */
export interface BroadcastUpdatedEvent {
  broadcastId: string;
  status: BroadcastStatus;
  stats: BroadcastStats;
}

/** Server acknowledgement of a `message:new:<id>` subscribe frame. */
export interface SubscribedEvent {
  event: string;
}

/** A subscribe frame was refused (staff without access, or an unsubscribable event name). */
export interface SubscriptionDeniedEvent {
  event: string;
  reason: "forbidden" | "unknown_event";
}

/** Staff lost access to a conversation they were following (resolved or reassigned). */
export interface SubscriptionRevokedEvent {
  event: string;
  conversationId: string;
}

/**
 * Event name → payload. Dynamic names (`escalation:assigned:${userId}`,
 * `message:new:${conversationId}`) share the payload of their base event.
 */
export interface SocketEventMap {
  "conversation:updated": ConversationUpdatedEvent;
  "escalation:new": EscalationNewEvent;
  "escalation:assigned": EscalationAssignedEvent;
  "message:new": MessageNewEvent;
  "settings:updated": SettingsUpdatedEvent;
  "customer:updated": CustomerUpdatedEvent;
  "broadcast:updated": BroadcastUpdatedEvent;
  "ig_comment:new": IgCommentNewEvent;
  "ig_comment:updated": IgCommentUpdatedEvent;
  "task:created": Record<string, unknown>;
  "task:updated": Record<string, unknown>;
  "task:moved": Record<string, unknown>;
  "presence:changed": {
    userId: string;
    status: string;
    manualStatus?: "available" | "busy" | "dnd" | "brb" | "away" | "offline" | null | undefined;
    statusMessage?: string | null | undefined;
  };
  subscribed: SubscribedEvent;
  "subscription:denied": SubscriptionDeniedEvent;
  "subscription:revoked": SubscriptionRevokedEvent;
  [key: `escalation:assigned:${string}`]: EscalationAssignedEvent;
  [key: `message:new:${string}`]: MessageNewEvent;
}

export type SocketEventName = keyof SocketEventMap;

// ─── Instagram Comments & Rules ───────────────────────────────────────

export const IG_REPLY_MODES = ["none", "public", "dm", "both"] as const;
export type IgReplyMode = (typeof IG_REPLY_MODES)[number];

export const IG_COMMENT_CATEGORIES = [
  "job_enquiry",
  "how_to_apply",
  "salary",
  "eligibility",
  "compliment",
  "question",
  "complaint",
  "spam",
  "other",
] as const;
export type IgCommentCategory = (typeof IG_COMMENT_CATEGORIES)[number];

export const IG_COMMENT_ACTIONS = [
  "pending",
  "replied_public",
  "dm_sent",
  "replied_both",
  "skipped",
  "dismissed",
  "needs_attention",
  "failed",
] as const;
export type IgCommentAction = (typeof IG_COMMENT_ACTIONS)[number];

export const IG_COMMENT_CATEGORY_LABELS: Record<IgCommentCategory, string> = {
  job_enquiry: "Job Enquiry",
  how_to_apply: "How to Apply",
  salary: "Salary",
  eligibility: "Eligibility",
  compliment: "Compliment",
  question: "Question",
  complaint: "Complaint",
  spam: "Spam",
  other: "Other",
};

export const IG_COMMENT_ACTION_LABELS: Record<IgCommentAction, string> = {
  pending: "Pending",
  replied_public: "Replied publicly",
  dm_sent: "DM sent",
  replied_both: "Replied + DM",
  skipped: "Skipped",
  dismissed: "Dismissed",
  needs_attention: "Needs attention",
  failed: "Failed",
};

export const IG_REPLY_MODE_LABELS: Record<IgReplyMode, string> = {
  none: "No reply",
  public: "Public",
  dm: "DM",
  both: "Both",
};

export interface IgRule {
  id: string;
  businessId: string;
  name: string;
  keywords: string[];
  categories: IgCommentCategory[];
  mediaIds: string[];
  replyMode: IgReplyMode;
  publicReplyText: string | null;
  dmText: string | null;
  isActive: boolean;
  priority: number;
  createdByUserId?: string | null;
  updatedByUserId?: string | null;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface IgComment {
  id: string;
  businessId: string;
  metaCommentId: string;
  parentCommentId: string | null;
  mediaId: string;
  mediaType: "reel" | "post" | "carousel" | null;
  mediaPermalink: string | null;
  mediaThumbnailUrl: string | null;
  mediaCaption: string | null;
  commenterIgId: string;
  commenterUsername: string | null;
  commenterProfilePicUrl: string | null;
  text: string;
  commentedAt: ISODateString;
  category: IgCommentCategory | null;
  matchedRuleId: string | null;
  matchedBy: "keyword" | "ai" | null;
  action: IgCommentAction;
  skipReason: string | null;
  publicReplyId: string | null;
  publicReplyText: string | null;
  dmMessageId: string | null;
  dmText: string | null;
  customerId: string | null;
  conversationId: string | null;
  error: string | null;
  handledByUserId: string | null;
  processedAt: ISODateString | null;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface IgMedia {
  id: string;
  mediaType: "reel" | "post" | "carousel";
  caption: string;
  permalink: string;
  thumbnailUrl: string;
  timestamp: string;
}

export interface IgSettings {
  enabled: boolean;
  aiClassification: boolean;
}

export interface IgStatsBucket {
  comments: number;
  autoReplied: number;
  needsAttention: number;
}

export interface IgStats {
  today: IgStatsBucket;
  last7d: IgStatsBucket;
}

export interface IgTestResult {
  category: IgCommentCategory;
  matchedRule: { id: string; name: string } | null;
  matchedBy: "keyword" | "ai" | null;
  wouldDo: "public" | "dm" | "both" | "needs_attention" | "skip";
  publicPreview: string | null;
  dmPreview: string | null;
}

export interface IgCommentsCounts {
  all: number;
  pending: number;
  needs_attention: number;
  replied: number;
  skipped: number;
  dismissed: number;
  failed: number;
}

export interface IgCommentsResponse {
  comments: IgComment[];
  pagination: Pagination;
  counts: IgCommentsCounts;
}

export interface IgCommentNewEvent {
  commentId: string;
}

export interface IgCommentUpdatedEvent {
  commentId: string;
  action: string;
}

// ─── Products ────────────────────────────────────────────────────────

export interface ProductSize {
  name: string;
  price: number;
}

export interface Product {
  id: string;
  businessId: string;
  slug: string;
  name: string;
  description: string | null;
  sizes: ProductSize[];
  leadTimeDays: number;
  customizable: boolean;
  customOptions: string[];
  images: string[];
  isActive: boolean;
  sortOrder: number;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface ProductsResponse {
  products: Product[];
}

export interface ProductResponse {
  product: Product;
}

export interface CreateProductRequest {
  name: string;
  slug?: string;
  description?: string | null;
  sizes: ProductSize[];
  leadTimeDays?: number;
  customizable?: boolean;
  customOptions?: string[];
  images?: string[];
  isActive?: boolean;
  sortOrder?: number;
}

export interface UpdateProductRequest {
  name?: string;
  slug?: string;
  description?: string | null;
  sizes?: ProductSize[];
  leadTimeDays?: number;
  customizable?: boolean;
  customOptions?: string[];
  images?: string[];
  isActive?: boolean;
  sortOrder?: number;
}

export interface UploadSignatureResponse {
  configured: boolean;
  cloudName?: string;
  apiKey?: string | null;
  timestamp?: number;
  folder?: string;
  signature?: string;
  uploadPreset?: string | null;
}

// ─── Payments ────────────────────────────────────────────────────────────────

export type PaymentKind = "advance" | "balance" | "other";
export type PaymentStatus = "pending" | "paid" | "void";

export interface Payment {
  id: string;
  businessId: string;
  orderId: string;
  kind: PaymentKind;
  amount: number;
  status: PaymentStatus;
  method?: string | null;
  reference?: string | null;
  note?: string | null;
  paymentLink?: string | null;
  upiLink?: string | null;
  paidAt?: ISODateString | null;
  recordedByUserId?: string | null;
  voidedReason?: string | null;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface PaymentLinkDetails {
  paymentId: string;
  orderId: string;
  orderNo?: string | number;
  customerName?: string;
  customerPhone?: string | null;
  channel?: string;
  amount: number;
  kind: PaymentKind;
  status: PaymentStatus;
  paymentUrl: string;
  upiLink: string;
  upiId: string;
  businessName: string;
  formattedMessage: string;
}

export interface SendPaymentRequestResponse {
  ok: boolean;
  sent: boolean;
  deliveryStatus: "sent" | "failed";
  channel: string;
  messageId?: string;
  preview?: string;
  error?: string;
}

export interface PublicPaymentResponse {
  payment: {
    id: string;
    kind: PaymentKind;
    amount: number;
    status: PaymentStatus;
    method?: string | null;
    reference?: string | null;
    note?: string | null;
    paymentLink?: string | null;
    paidAt?: ISODateString | null;
    createdAt: ISODateString;
  };
  order: {
    id?: string;
    orderNo?: string | number;
    customerName?: string;
    totalAmount?: number | string;
    status?: string;
  } | null;
  business: {
    name: string;
    upiId: string;
  };
  upiLink: string;
  paymentUrl: string;
}

export interface PaymentSummary {
  orderTotal: number;
  totalPaid: number;
  totalPending: number;
  totalVoid?: number;
  balanceDue: number;
  paymentState: "fully_paid" | "partially_paid" | "unpaid";
}

export interface OrderPaymentsResponse {
  payments: Payment[];
  summary: PaymentSummary;
}

export interface RecordPaymentRequest {
  kind: PaymentKind;
  amount: number;
  method?: string;
  reference?: string | null;
  note?: string | null;
  markPaidImmediately?: boolean;
}

export interface MarkPaidRequest {
  method?: string;
  reference?: string | null;
}

export interface VoidPaymentRequest {
  reason: string;
}

// ─── Orders ──────────────────────────────────────────────────────────────────

export const ORDER_STATUSES = [
  "pending",
  "confirmed",
  "in_production",
  "ready",
  "dispatched",
  "delivered",
  "cancelled",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export interface DbOrderItem {
  id: string;
  orderId: string;
  productId?: string | null;
  productName: string;
  productDescription?: string | null;
  quantity: number;
  unitPrice: string | number;
  lineTotal?: string | number;
  customizations?: Record<string, unknown>;
  createdAt: ISODateString;
}

export interface DbOrder {
  id: string;
  businessId: string;
  customerId?: string | null;
  orderNo: string;
  customerName: string;
  customerPhone?: string | null;
  customerEmail?: string | null;
  channel: "whatsapp" | "instagram";
  status: OrderStatus;
  fulfillmentType?: "pickup" | "delivery";
  invoiceType?: "gst" | "normal";
  customerGstin?: string | null;
  gstRate?: number;
  gstAmount?: string | number;
  conversationId?: string | null;
  subtotal: string | number;
  deliveryCharge: string | number;
  discountAmount: string | number;
  totalAmount: string | number;
  currency: string;
  shippingAddress?: string | null;
  courier?: string | null;
  trackingId?: string | null;
  customerNotes?: string | null;
  internalNotes?: string | null;
  expectedDeliveryDate?: string | null;
  productionStartedAt?: ISODateString | null;
  productionDays?: number;
  urgency?: "normal" | "approaching" | "overdue";
  dispatchedAt?: ISODateString | null;
  deliveredAt?: ISODateString | null;
  isDeleted: boolean;
  createdAt: ISODateString;
  updatedAt: ISODateString;
  items: DbOrderItem[];
  paymentSummary?: PaymentSummary;
}

export interface OrderListResponse {
  orders: DbOrder[];
  statusCounts: {
    all: number;
    pending: number;
    confirmed: number;
    in_production: number;
    ready: number;
    dispatched: number;
    delivered: number;
    cancelled: number;
  };
  total: number;
}

export interface OrderResponse {
  ok: boolean;
  order: DbOrder;
}

export interface CreateOrderItemInput {
  productId?: string | null | undefined;
  productName: string;
  productDescription?: string | null | undefined;
  quantity: number;
  unitPrice: number;
  customizations?: Record<string, unknown> | undefined;
}

export interface CreateOrderRequest {
  orderNo?: string | undefined;
  customerName: string;
  customerPhone?: string | null | undefined;
  customerEmail?: string | null | undefined;
  customerId?: string | null | undefined;
  channel?: "whatsapp" | "instagram" | undefined;
  status?: OrderStatus | undefined;
  fulfillmentType?: "pickup" | "delivery" | undefined;
  invoiceType?: "gst" | "normal" | undefined;
  customerGstin?: string | null | undefined;
  gstRate?: number | undefined;
  conversationId?: string | null | undefined;
  shippingAddress?: string | null | undefined;
  courier?: string | null | undefined;
  trackingId?: string | null | undefined;
  expectedDeliveryDate?: string | null | undefined;
  customerNotes?: string | null | undefined;
  internalNotes?: string | null | undefined;
  deliveryCharge?: number | undefined;
  discountAmount?: number | undefined;
  items: CreateOrderItemInput[];
}

export interface UpdateOrderRequest {
  customerName?: string | undefined;
  customerPhone?: string | null | undefined;
  customerEmail?: string | null | undefined;
  channel?: "whatsapp" | "instagram" | undefined;
  status?: OrderStatus | undefined;
  fulfillmentType?: "pickup" | "delivery" | undefined;
  invoiceType?: "gst" | "normal" | undefined;
  customerGstin?: string | null | undefined;
  gstRate?: number | undefined;
  conversationId?: string | null | undefined;
  shippingAddress?: string | null | undefined;
  courier?: string | null | undefined;
  trackingId?: string | null | undefined;
  expectedDeliveryDate?: string | null | undefined;
  customerNotes?: string | null | undefined;
  internalNotes?: string | null | undefined;
  deliveryCharge?: number | undefined;
  discountAmount?: number | undefined;
  items?: CreateOrderItemInput[] | undefined;
}

export interface UpdateOrderStatusRequest {
  status: OrderStatus;
  trackingId?: string | null | undefined;
  courier?: string | null | undefined;
  sendNotification?: boolean | undefined;
  customMessage?: string | null | undefined;
}

export interface OrderMessage {
  id: string;
  conversationId: string;
  businessId: string;
  direction: Direction;
  senderType: SenderType;
  senderId: string | null;
  content: string | null;
  mediaUrls: string[];
  metaMessageId: string | null;
  deliveryStatus: DeliveryStatus;
  metadata: {
    orderId?: string;
    orderNo?: string;
    status?: OrderStatus;
    templateId?: string | null;
    templateName?: string | null;
    channel?: string;
    type?: string;
    error?: string | null;
    retriedAt?: string;
    [key: string]: unknown;
  };
  createdAt: ISODateString;
}

export interface SendProgressUpdateRequest {
  templateId?: string | null | undefined;
  text: string;
}

export interface OrderNotificationItem {
  id: string;
  orderId: string;
  orderNo: string;
  customerName: string;
  status: OrderStatus;
  action: "order_notification_sent" | "order_notification_failed" | "order_notification_skipped";
  deliveryStatus: "sent" | "failed" | "skipped";
  channel: "whatsapp" | "instagram";
  templateName?: string | null | undefined;
  type?: string | undefined;
  preview: string;
  error?: string | null | undefined;
  createdAt: ISODateString;
  actorName?: string | null | undefined;
}

export interface OrderNotificationListResponse {
  notifications: OrderNotificationItem[];
}

// ─── Customers (admin only) ──────────────────────────────────────────────────

/** Mirrors backend/src/lib/segments.ts. "all" is not a membership segment. */
export const CUSTOMER_SEGMENTS = [
  "favourites",
  "priority",
  "new",
  "screened",
  "shortlisted",
  "interview",
  "placed",
  "rejected",
] as const;
export type CustomerSegment = (typeof CUSTOMER_SEGMENTS)[number];

export const SEGMENTS = ["all", ...CUSTOMER_SEGMENTS] as const;
export type Segment = (typeof SEGMENTS)[number];

export const SEGMENT_LABELS: Record<Segment, string> = {
  all: "All candidates",
  favourites: "Starred",
  priority: "Priority",
  new: "New leads",
  screened: "Screened",
  shortlisted: "Shortlisted",
  interview: "In interview",
  placed: "Placed",
  rejected: "Rejected",
};

export const CUSTOMER_SORTS = ["recent", "spend", "orders", "name"] as const;
export type CustomerSort = (typeof CUSTOMER_SORTS)[number];

export interface CustomerListItem {
  id: string;
  name: string | null;
  handleOrPhone: string;
  channel: ChannelType;
  city: string | null;
  language: string | null;
  notes: string | null;
  isFavourite: boolean;
  isPriority: boolean;
  optedOut: boolean;
  optedOutAt: ISODateString | null;
  createdAt: ISODateString;
  /** Latest conversation (by lastMessageAt, then createdAt). */
  conversationId: string | null;
  conversationState: ConvState | null;
  lastMessageAt: ISODateString | null;
  ordersCount: number;
  contactType?: "customer" | "lead";
  contactTypeOverride?: "customer" | null;
  leadStage?: LeadStage;
  experienceYears?: number | null;
  experienceLevel?: string | null;
  jobPreferences?: {
    roles?: string[];
    shift?: string;
    locations?: string[];
    expectedCtc?: string;
  };
  skills?: string[];
  leadCategory?: string | null;
  fitScore?: number | null;
  resumeUrl?: string | null;
  resumeFileName?: string | null;
  resumeMimeType?: string | null;
  resumeSizeBytes?: number | null;
  roleApplied?: string | null;
  source?: string | null;
  assignedToUserId?: string | null;
  assignedTo?: { id: string; name: string } | null;
  nextInterview?: {
    id: string;
    scheduledAt: ISODateString;
    mode: "online" | "onsite";
    status: string;
    locationOrLink: string | null;
    interviewerName: string | null;
  } | null;
  /** Rupees. */
  totalSpend: number;
  lastOrderAt: ISODateString | null;
  segments: CustomerSegment[];
}

export interface CustomerListParams extends PageParams {
  segment?: Segment;
  type?: "all" | "customer" | "lead";
  leadStage?: LeadStage;
  experienceLevel?: string;
  leadCategory?: string;
  assignedToUserId?: string;
  mine?: "true" | "false";
  search?: string;
  city?: string;
  language?: string;
  channel?: ChannelType;
  sort?: CustomerSort;
}

export interface CustomerListResponse {
  customers: CustomerListItem[];
  pagination: Pagination;
  /** Per segment for the whole business (search/city/language/channel not applied). */
  counts: Record<Segment, number>;
  typeCounts?: {
    all: number;
    customers: number;
    leads: number;
  };
}

export interface CustomerResponse {
  customer: CustomerListItem;
}

export interface UpdateCustomerRequest {
  name?: string | null;
  city?: string | null;
  notes?: string | null;
  isFavourite?: boolean;
  isPriority?: boolean;
  optedOut?: boolean;
  /** Admin: "customer" force-marks a lead as a customer; null clears the override. */
  contactTypeOverride?: "customer" | null;
  leadStage?: LeadStage;
  assignedToUserId?: string | null;
  resumeUrl?: string | null;
  roleApplied?: string | null;
  source?: string | null;
}

export interface CustomerOrderSummary {
  id: string;
  orderNo: string;
  status: OrderStatus;
  totalAmount: number;
  createdAt: ISODateString;
  itemsCount: number;
}

export interface CustomerOrdersResponse {
  orders: CustomerOrderSummary[];
}

// ─── Broadcasts (admin only) ─────────────────────────────────────────────────

export const BROADCAST_STATUSES = ["draft", "scheduled", "sending", "sent", "cancelled", "failed"] as const;
export type BroadcastStatus = (typeof BROADCAST_STATUSES)[number];

export const BROADCAST_RECIPIENT_STATUSES = ["pending", "sent", "delivered", "read", "failed"] as const;
export type BroadcastRecipientStatus = (typeof BROADCAST_RECIPIENT_STATUSES)[number];

export type BroadcastAction = "draft" | "schedule" | "send_now";

export interface BroadcastFilters {
  city?: string;
  language?: string;
  excludeComplaints?: boolean;
}

/** Recipient counts by status. */
export interface BroadcastStats {
  pending: number;
  sent: number;
  delivered: number;
  read: number;
  failed: number;
}

export interface BroadcastSummary {
  id: string;
  name: string;
  templateId: string;
  templateName: string | null;
  segment: Segment;
  filters: BroadcastFilters;
  variables: Record<string, string>;
  status: BroadcastStatus;
  scheduledAt: ISODateString | null;
  startedAt: ISODateString | null;
  completedAt: ISODateString | null;
  /** Audience snapshot size (0 until sending starts). */
  recipientCount: number;
  error: string | null;
  stats: BroadcastStats;
  createdAt: ISODateString;
  createdByUserId: string | null;
}

export interface BroadcastRecipient {
  id: string;
  customerId: string;
  customerName: string | null;
  phone: string;
  status: BroadcastRecipientStatus;
  error: string | null;
  sentAt: ISODateString | null;
  deliveredAt: ISODateString | null;
  readAt: ISODateString | null;
}

export interface BroadcastListParams extends PageParams {
  status?: BroadcastStatus;
}

export interface BroadcastListResponse {
  broadcasts: BroadcastSummary[];
  pagination: Pagination;
}

export interface BroadcastDetailResponse {
  broadcast: BroadcastSummary;
  recipients: BroadcastRecipient[];
  pagination: Pagination;
}

export interface BroadcastResponse {
  broadcast: BroadcastSummary;
}

export interface AudienceParams {
  segment?: Segment;
  city?: string;
  language?: string;
  excludeComplaints?: boolean;
}

export interface AudienceResponse {
  count: number;
  /** BROADCAST_MAX_RECIPIENTS */
  max: number;
}

export interface CreateBroadcastRequest {
  name: string;
  templateId: string;
  segment: Segment;
  filters?: BroadcastFilters;
  variables?: Record<string, string>;
  /** ISO with offset. Required (≥ now + 1 min) for action "schedule". */
  scheduledAt?: string | null;
  action: BroadcastAction;
}

export interface UpdateBroadcastRequest {
  name?: string;
  templateId?: string;
  segment?: Segment;
  filters?: BroadcastFilters;
  variables?: Record<string, string>;
  scheduledAt?: string | null;
  action?: "schedule" | "send_now";
}

// ─── Employee profile + 2FA ─────────────────────────────────────────

export const GENDERS = ["male", "female", "other", "prefer_not"] as const;
export type Gender = (typeof GENDERS)[number];

export interface EmployeeProfile {
  employeeCode: string | null;
  phone: string | null;
  /** YYYY-MM-DD */
  dateOfBirth: string | null;
  gender: Gender | null;
  addressLine: string | null;
  city: string | null;
  state: string | null;
  pincode: string | null;
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
  emergencyContactRelation: string | null;
  designation: string | null;
  department: string | null;
  /** YYYY-MM-DD */
  joiningDate: string | null;
  photoUrl?: string | null;
  profileCompletedAt?: ISODateString | null;
  /** Optional "More about you" fields (do not count toward completion). */
  alternatePhone?: string | null;
  personalEmail?: string | null;
  bloodGroup?: string | null;
  maritalStatus?: string | null;
  qualification?: string | null;
  yearsOfExperience?: number | null;
  employmentType?: EmploymentType | null;
  workLocation?: string | null;
  skills?: string | string[] | null;
  linkedinUrl?: string | null;
  previousEmployer?: string | null;
  noticePeriodDays?: number | null;
}

export const EMPLOYMENT_TYPES = ["full_time", "part_time", "intern", "contract"] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];

/** Editable fields (PUT /profile/me). employeeCode is HR-only (PUT /users/:id/profile). */
export type ProfileInput = Partial<Omit<EmployeeProfile, "photoUrl" | "profileCompletedAt">>;

export interface ProfileResponse {
  profile: EmployeeProfile | null;
  /** 0-100 */
  completion: number;
  completed: boolean;
}

export interface MfaSetupResponse {
  otpauthUri: string;
  secret: string;
}

export interface MfaEnableResponse {
  recoveryCodes: string[];
}

export interface MfaDisableRequest {
  password: string;
  code: string;
}

// ─── Interviews & Candidate CRM ─────────────────────────────────────────────

export type InterviewMode = "online" | "onsite";
export type InterviewStatus = "scheduled" | "rescheduled" | "completed" | "cancelled";

export interface InterviewItem {
  id: string;
  businessId: string;
  customerId: string;
  conversationId: string | null;
  scheduledAt: ISODateString;
  durationMinutes: number;
  mode: InterviewMode;
  locationOrLink: string | null;
  interviewerUserId: string | null;
  roleApplied: string | null;
  status: InterviewStatus;
  notes: string | null;
  cancelReason: string | null;
  confirmationSentAt: ISODateString | null;
  createdByUserId: string | null;
  createdAt: ISODateString;
  updatedAt: ISODateString;
  candidate: {
    id: string;
    name: string | null;
    handleOrPhone: string;
    channel: ChannelType;
    leadStage: LeadStage;
    roleApplied: string | null;
    conversationId: string | null;
  } | null;
  interviewer: {
    id: string;
    name: string;
    email: string;
  } | null;
}

export interface InterviewListResponse {
  interviews: InterviewItem[];
  pagination?: Pagination;
}

export interface InterviewResponse {
  interview: InterviewItem;
}

export interface CreateInterviewRequest {
  customerId: string;
  scheduledAt?: string | undefined;
  date?: string | undefined;
  time?: string | undefined;
  durationMinutes?: number | undefined;
  mode: InterviewMode;
  locationOrLink?: string | null | undefined;
  interviewerUserId?: string | null | undefined;
  roleApplied?: string | null | undefined;
  notes?: string | null | undefined;
}

export interface UpdateInterviewRequest {
  scheduledAt?: string | undefined;
  date?: string | undefined;
  time?: string | undefined;
  durationMinutes?: number | undefined;
  mode?: InterviewMode | undefined;
  locationOrLink?: string | null | undefined;
  interviewerUserId?: string | null | undefined;
  roleApplied?: string | null | undefined;
  notes?: string | null | undefined;
  status?: InterviewStatus | undefined;
  cancelReason?: string | null | undefined;
}

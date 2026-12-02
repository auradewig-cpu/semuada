import { sql } from "drizzle-orm";
import { pgTable, text, varchar, numeric, integer, boolean, timestamp, uuid, jsonb, date, index, unique } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";

export const products = pgTable("products", {
  id: uuid("id").defaultRandom().primaryKey(),
  productId: text("product_id"),
  productName: text("product_name").notNull(),
  price: numeric("price").notNull(),
  originalPrice: numeric("original_price"),
  sales: integer("sales").default(0),
  category: text("category").notNull(),
  subcategory: text("subcategory"),
  affiliateUrl: text("affiliate_url"),
  imageUrl: text("image_url"),
  imageUrls: text("image_urls").array(),
  rating: numeric("rating").default("0"),
  commission: numeric("commission").default("0"),
  dikirim_dari: text("dikirim_dari"),
  toko: text("toko"),
  item: text("item"),
  video_url: text("video_url"),
  isFeatured: boolean("is_featured").default(false),
  featuredOrder: integer("featured_order"),
  stockAvailable: boolean("stock_available").default(true),
  clicks: integer("clicks").default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
}, (table) => [
  // Until these, `products` carried nothing but its primary key, so every
  // storefront read was a sequential scan plus a sort. One index per hot query
  // shape -- deliberately not one per sort option, since the less-used sorts
  // (clicks/sales/price) don't justify the write cost on scraper bulk inserts.

  // Category grid: where category = ? and price between ? order by created_at desc
  index("products_category_created_at_idx").on(table.category, table.createdAt.desc()),
  // Subcategory grid, and SELECT DISTINCT category, subcategory in
  // lib/categories.ts + /api/options/item (index-only scan).
  index("products_category_subcategory_created_at_idx").on(table.category, table.subcategory, table.createdAt.desc()),
  // Homepage grid: same query without the category predicate.
  index("products_created_at_idx").on(table.createdAt.desc()),
  // Featured carousel: where is_featured = true order by featured_order asc
  index("products_featured_order_idx").on(table.isFeatured, table.featuredOrder),
  // /api/options/dikirim-dari runs on every page view and only reads this column.
  index("products_dikirim_dari_idx").on(table.dikirim_dari),
]);

export const productAnalytics = pgTable("product_analytics", {
  id: uuid("id").defaultRandom().primaryKey(),
  productId: text("product_id").notNull(),
  eventType: text("event_type").notNull(), // 'click', 'view', 'purchase'
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
});

// History of the Analytics tab's "Reset Total Klik". The latest reset_at is
// where click counting starts; product_analytics itself is never deleted, so
// undoing a reset (deleting its row) brings the older numbers straight back.
// Created by scripts/migrate-click-resets.sql.
export const clickResets = pgTable("click_resets", {
  id: uuid("id").defaultRandom().primaryKey(),
  resetAt: timestamp("reset_at", { withTimezone: true }).notNull().defaultNow(),
  clicksBefore: integer("clicks_before").notNull(),
}, (table) => [
  index("click_resets_reset_at_idx").on(table.resetAt.desc()),
]);

export const settings = pgTable("settings", {
  id: uuid("id").defaultRandom().primaryKey(),
  showCategoryFilter: boolean("show_category_filter").default(true),
  facebookPixelId: text("facebook_pixel_id"),
  googleAnalyticsId: text("google_analytics_id"),
  siteName: text("site_name").default("SEMUADA"),
  siteTagline: text("site_tagline"),
  logoUrl: text("logo_url"),
  faviconUrl: text("favicon_url"),
  contactEmail: text("contact_email"),
  contactPhone: text("contact_phone"),
  contactAddress: text("contact_address"),
  whatsappNumber: text("whatsapp_number"),
  socialFacebookUrl: text("social_facebook_url"),
  socialTwitterUrl: text("social_twitter_url"),
  socialInstagramUrl: text("social_instagram_url"),
  seoMetaDescription: text("seo_meta_description"),
  ogImageUrl: text("og_image_url"),
  maintenanceMode: boolean("maintenance_mode").default(false),
  maintenanceMessage: text("maintenance_message"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
});

export const users = pgTable("users", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  username: text("username").notNull().unique(),
  password: text("password").notNull(),
});

export const characters = pgTable("characters", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  photoUrl: text("photo_url").notNull(),
  description: text("description"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
});

export const aiSettings = pgTable("ai_settings", {
  id: uuid("id").defaultRandom().primaryKey(),
  geminiApiKey: text("gemini_api_key"),
  geminiModel: text("gemini_model").default("gemini-flash-latest"),
  groqApiKey: text("groq_api_key"),
  openrouterApiKey: text("openrouter_api_key"),
  deepseekApiKey: text("deepseek_api_key"),
  providerOrder: text("provider_order").array().default(sql`ARRAY['gemini','groq','openrouter','deepseek']`),
  narrationWpm: integer("narration_wpm").default(180),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
});

export const contentGenerations = pgTable("content_generations", {
  id: uuid("id").defaultRandom().primaryKey(),
  productId: text("product_id").notNull(),
  characterId: uuid("character_id"),
  style: text("style").notNull(),
  output: text("output").notNull(),
  // Fingerprint of the creative choices that produced this generation, kept as
  // real columns (not parsed out of `output`'s JSON) so the learning pipeline
  // (Phase 5) can GROUP BY them cheaply. All nullable: old rows predate these
  // and are never backfilled. auto_selected marks whether the choice came from
  // the Creative Director (Stage A) or was picked manually by the user.
  mechanism: text("mechanism"),
  languageTone: text("language_tone"),
  aiTool: text("ai_tool"),
  platform: text("platform"),
  realismProfile: text("realism_profile"),
  sceneCount: integer("scene_count"),
  totalDuration: integer("total_duration"),
  autoSelected: boolean("auto_selected").default(false),
  // Denormalized copies of fields already inside `output`'s JSON -- kept as
  // real columns (rather than parsing the blob) so lib/content-generator/
  // variationContext.ts can cheaply query recent generations per product to
  // nudge the AI away from repeating itself. Nullable: old rows predate this
  // and are never backfilled, only new rows going forward carry these.
  hookArchetype: text("hook_archetype"),
  contentGoal: text("content_goal"),
  ctaType: text("cta_type"),
  caption: text("caption"),
  hashtags: text("hashtags").array(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
});

// Uploaded final-render videos (from Google Flow etc.), organized by the
// product's category at upload time. Deliberately its own table rather than
// hung off `content_generations` -- that table is write-only/orphaned (no id
// ever returned to the client, no update path), so this is a clean slate
// purpose-built for the video library + future social scheduling feature.
// One Cloudinary account per product category (free-tier storage is spread
// across several accounts to scale past a single account's quota). Category
// is unique -- resolveStorageAccount() in lib/videoStorage.ts falls back to
// the "Perawatan & Kecantikan" row for any category without its own account.
export const videoStorageAccounts = pgTable("video_storage_accounts", {
  id: uuid("id").defaultRandom().primaryKey(),
  category: text("category").notNull().unique(),
  cloudName: text("cloud_name").notNull(),
  apiKey: text("api_key").notNull(),
  apiSecret: text("api_secret").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
});

export const videoContents = pgTable("video_contents", {
  id: uuid("id").defaultRandom().primaryKey(),
  // Nullable: videos uploaded manually (not through Content Generator) are
  // tied to a category only, not necessarily a specific product row.
  productId: uuid("product_id"),
  category: text("category").notNull(),
  subcategory: text("subcategory"),
  caption: text("caption"),
  hashtags: text("hashtags").array(),
  promptSnapshot: text("prompt_snapshot"),
  videoUrl: text("video_url").notNull(),
  cloudinaryPublicId: text("cloudinary_public_id").notNull(),
  // Which Cloudinary account this video's bytes actually live in -- fixed at
  // upload time (see sign/route.ts), never re-resolved later, so adding a
  // dedicated account for a category afterward doesn't strand old videos.
  storageAccountId: uuid("storage_account_id").references(() => videoStorageAccounts.id),
  // Links a Content Generator output to the video uploaded from it -- the
  // fingerprint/learning pipeline (Phase 5) reads performance through this FK
  // instead of matching by caption text, which silently misattributes ~15% of
  // videos. Nullable because manual uploads genuinely have no generation.
  // content_generations.product_id is text while video_contents.product_id is
  // uuid -- both store products.id, so joins must cast one side with ::text.
  contentGenerationId: uuid("content_generation_id").references(() => contentGenerations.id, { onDelete: "set null" }),
  // Which scheduler account this video is RESERVED for. NULL = the shared
  // per-category pool any account may draw from (the original and still the
  // default behaviour).
  //
  // Exists so one account can own a run of near-identical videos -- e.g. 30
  // angles of the same folding table -- without a sibling account in the same
  // category picking one up. Near-duplicate content surfacing on two related
  // accounts is what gets them flagged, and it had already happened: 12
  // products went out on two accounts each, one of them on the very same day.
  // claimNextVideos() therefore treats a reserved video as untouchable by
  // anyone else; see lib/scheduler/videoPool.ts for the two-stage claim.
  //
  // ON DELETE SET NULL, unlike scheduled_posts' deliberate NO ACTION: this is
  // a routing hint, not history, so deleting an account must return its videos
  // to the shared pool rather than strand them.
  schedulerAccountId: uuid("scheduler_account_id").references(() => schedulerAccounts.id, { onDelete: "set null" }),
  // The rotated buy line that tops the post, e.g. "Checkout Murah : https://...".
  // Kept apart from `caption` because platforms get different heads: Threads
  // and Facebook carry this line (links are clickable there), TikTok/IG/YouTube
  // get "Link di bio" instead -- see composePostText() in lib/postText.ts.
  // Null on every video uploaded before this existed, which keeps their post
  // text byte-identical to what it always was.
  linkLine: text("link_line"),
  // "AGL-010": which angle of a bulk upload this is, taken from the file name.
  // Stored even when the code is not shown in the caption, so the dashboard can
  // name the angle that performed.
  angleCode: text("angle_code"),
  // Groups one bulk upload, so two "AGL-010"s of the same product uploaded in
  // different batches never read as the same video.
  uploadBatchId: uuid("upload_batch_id"),
  // Lifecycle: "uploaded" (available in the scheduler's video pool) ->
  // "scheduled" (claimed by one scheduled_posts row, prevents double-claim
  // across accounts sharing a category) -> "posted" (successfully posted,
  // trashedAt set -- see below).
  status: text("status").default("uploaded"),
  // Set when a post using this video succeeds. Starts the 30-day countdown
  // before the trash-purge cron destroys the Cloudinary asset (see
  // destroyVideoAsset() in lib/videoStorage.ts). Null = not yet posted / not
  // in trash.
  trashedAt: timestamp("trashed_at", { withTimezone: true }),
  // Set once the Cloudinary asset has actually been destroyed. The row is
  // kept as a lightweight tombstone rather than deleted, because
  // scheduled_posts.video_content_id references it (ON DELETE NO ACTION) --
  // deleting a video that was ever posted raises a foreign-key violation,
  // which is exactly what broke both the purge cron and the manual-delete
  // route. Keeping the row also preserves the posting log's context
  // (caption/prompt/category) for later performance analysis, at a cost of a
  // few thousand text rows per year. Purged rows are filtered out of the
  // video-library API so they stay invisible in the admin UI.
  purgedAt: timestamp("purged_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
});

// One row per social-scheduling "akun" (business account) -- credentials for
// the two providers that together cover its 5 platforms, plus its own
// rotating posting-time pattern. Platform-to-provider is fixed by the user's
// actual free-tier connections (Buffer: TikTok/Instagram/YouTube, Zernio:
// Threads/Facebook Page), not a free choice -- see the per-platform account-id
// columns below, each implicitly tied to whichever provider covers it.
export const schedulerAccounts = pgTable("scheduler_accounts", {
  id: uuid("id").defaultRandom().primaryKey(),
  label: text("label").notNull(),
  // Which Video Library category this account's post queue draws from.
  // Multiple accounts CAN share a category -- claimNextVideos() (see
  // lib/scheduler/videoPool.ts) claims FIFO inside a transaction so the same
  // video is never handed to two accounts.
  category: text("category").notNull(),
  bufferApiKey: text("buffer_api_key"),
  zernioApiKey: text("zernio_api_key"),
  // Connected-channel IDs, obtained from each provider's own dashboard/API --
  // entered manually by the user, same convention as videoStorageAccounts'
  // manual cloudName/apiKey/apiSecret entry.
  tiktokAccountId: text("tiktok_account_id"),
  instagramAccountId: text("instagram_account_id"),
  youtubeAccountId: text("youtube_account_id"),
  threadsAccountId: text("threads_account_id"),
  facebookPageAccountId: text("facebook_page_account_id"),
  // DEPRECATED -- no longer read by anything. Posting times used to be typed
  // in by hand per account ("HH:mm", priority-ordered) and nudged by a small
  // daily jitter; nothing stopped two accounts sharing a time, and since each
  // account always posted at the same hours, the metrics could not tell a
  // good hour from a good account. Times are now allocated automatically for
  // the whole fleet -- see postsPerDay/slotLane below and
  // lib/scheduler/rotation.ts. Nullable and no longer written, but existing
  // values are kept as history.
  baseTimes: text("base_times").array(),
  // How many posts a day this account is set to (1..MAX_POSTS_PER_DAY = 5,
  // also a CHECK constraint). The warm-up below can hold a young account
  // under this; see postsAllowedToday().
  postsPerDay: integer("posts_per_day").notNull().default(5),
  // This account's permanent position in the daily time allocation, 0..35,
  // unique across all accounts (UNIQUE + CHECK in the database). Uniqueness
  // is the whole collision guarantee: on any given day distinct lanes map to
  // distinct offsets, so no two accounts ever post within 5 minutes of each
  // other. Assigned once, at insert, to the lowest free lane -- never changed
  // afterwards, or that account's cycle would restart mid-way.
  slotLane: integer("slot_lane").notNull().unique(),
  // When this account started posting, i.e. when its warm-up began: 1/day for
  // the first RAMP_PHASE_DAYS, 2/day for the next, then postsPerDay.
  // Brand-new accounts posting several times a day is a spam signal, and a
  // ban here costs a real social account -- so the ramp is keyed to each
  // account's OWN start date, letting an account added months from now warm
  // up from scratch instead of inheriting the others' cadence.
  // Null = no warm-up, post at postsPerDay from day one.
  rampStartedAt: timestamp("ramp_started_at", { withTimezone: true }),
  // DEPRECATED -- no longer read by anything. The rotation used to walk the
  // pattern forward by this many minutes per day; it now picks the day's
  // offset from a hash of (account id, date), which removed the arithmetic
  // progressions and the fleet-wide 10-day resynchronisation that the linear
  // walk produced. See lib/scheduler/rotation.ts. Kept as a column so no
  // history is destroyed, but it is not written on save any more.
  incrementMinutes: integer("increment_minutes").notNull().default(5),
  // DEPRECATED along with baseTimes: it was the ceiling the latest base time
  // could drift to. Nullable, no longer written or read; values kept.
  capTime: text("cap_time"),
  // Advances by 1 each time the daily build-schedule cron successfully runs
  // for this account. Purely a counter now -- slot times are derived from the
  // calendar date, so a missed run shifts nothing either way.
  rotationDayIndex: integer("rotation_day_index").notNull().default(0),
  // "YYYY-MM-DD" (Asia/Jakarta) of the last successful build for this
  // account -- guards against building twice for the same day, whether from
  // a duplicate cron invocation or the manual "Jadwalkan Sekarang" button
  // firing after the daily cron already ran. See buildScheduleForAccount()
  // in lib/scheduler/buildSchedule.ts.
  lastBuiltDate: text("last_built_date"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
});

// One row per queued/posted/failed scheduling attempt -- both the queue the
// dispatch cron drains and the permanent log of what was posted where.
export const scheduledPosts = pgTable("scheduled_posts", {
  id: uuid("id").defaultRandom().primaryKey(),
  schedulerAccountId: uuid("scheduler_account_id").notNull().references(() => schedulerAccounts.id),
  videoContentId: uuid("video_content_id").notNull().references(() => videoContents.id),
  scheduledFor: timestamp("scheduled_for", { withTimezone: true }).notNull(),
  // Snapshot of which platforms this account had configured at build time --
  // deliberately not re-derived from the account row at dispatch time, so a
  // credential change after the queue was built doesn't retroactively alter
  // an already-queued post's target list.
  platforms: text("platforms").array().notNull(),
  status: text("status").notNull().default("queued"),
  // Per-platform outcome, e.g. {"tiktok":{"ok":true,"postId":"..."},
  // "instagram":{"ok":false,"error":"..."}} -- lets one post row report
  // partial success across its 5 target platforms instead of one flat result.
  providerResults: jsonb("provider_results"),
  // When WE handed the post to the provider -- NOT when it went live. Since
  // the daily cron switched to scheduled hand-off, that is around 01:53 WIB
  // for a post that publishes in the evening: a measured average gap of 18.6
  // hours. Read it as "dispatched at".
  postedAt: timestamp("posted_at", { withTimezone: true }),
  // When the PROVIDER actually published it (Buffer's sentAt, Zernio's
  // publishedAt), filled in by the metrics sync. Both providers report this
  // and the code already fetched it, but nothing stored it -- so there was no
  // way to tell what time a post really went out, which is also the only way
  // to know whether the rotation's per-day jitter survives the hand-off or is
  // flattened by the provider's own scheduling. Null until the first sync
  // after publication.
  sentAt: timestamp("sent_at", { withTimezone: true }),
  errorMessage: text("error_message"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
});

// Daily performance snapshots per (post, platform), pulled from Buffer and
// Zernio by the sync-metrics cron. One row per calendar day (see the unique
// constraint) rather than one per sync run, so syncing several times a day
// refreshes that day's row instead of piling up duplicates.
//
// A time series rather than a single "latest" row because raw counts can't
// rank videos on their own -- a post from 3 days ago always out-measures one
// from 3 hours ago. Comparing videos fairly needs their numbers at the SAME
// age (views at 24h, 72h), which is only recoverable from history. History
// can't be backfilled either: whatever isn't captured as it happens is gone.
//
// ON DELETE CASCADE (unlike scheduled_posts' own FK, which deliberately has
// none) because these are purely derived numbers with no independent value:
// if the post they describe is removed, they should follow it rather than
// block its deletion -- exactly the failure that broke the video purge.
export const postMetrics = pgTable(
  "post_metrics",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    scheduledPostId: uuid("scheduled_post_id")
      .notNull()
      .references(() => scheduledPosts.id, { onDelete: "cascade" }),
    platform: text("platform").notNull(),
    // The calendar day this snapshot belongs to (Asia/Jakarta, matching the
    // scheduler's own timezone) -- part of the unique key, so it's stored
    // explicitly rather than derived from capturedAt at query time.
    capturedOn: date("captured_on").notNull(),
    capturedAt: timestamp("captured_at", { withTimezone: true }).defaultNow().notNull(),
    // When the PROVIDER last refreshed these numbers, not when we fetched
    // them. Buffer only re-ingests once a day, so its values can be ~24h
    // behind the network; without this there's no way to tell a genuinely
    // flat metric from a stale one.
    providerUpdatedAt: timestamp("provider_updated_at", { withTimezone: true }),
    views: integer("views"),
    impressions: integer("impressions"),
    reach: integer("reach"),
    reactions: integer("reactions"),
    comments: integer("comments"),
    shares: integer("shares"),
    saves: integer("saves"),
    clicks: integer("clicks"),
    follows: integer("follows"),
    engagementRate: numeric("engagement_rate"),
    // Whatever the provider returned that isn't modelled above (e.g. Zernio's
    // igReelsAvgWatchTime, Buffer's LinkedIn-only fields). Kept so a metric
    // we didn't anticipate isn't lost -- it can be promoted to a real column
    // later without having to re-fetch history that no longer exists.
    raw: jsonb("raw"),
  },
  (table) => [unique("post_metrics_post_platform_day").on(table.scheduledPostId, table.platform, table.capturedOn)]
);

export const insertProductSchema = createInsertSchema(products).omit({
  id: true,
  createdAt: true,
});

export const insertProductAnalyticsSchema = createInsertSchema(productAnalytics).omit({
  id: true,
  createdAt: true,
});

export const insertSettingsSchema = createInsertSchema(settings).omit({
  id: true,
  updatedAt: true,
});

export const insertUserSchema = createInsertSchema(users).pick({
  username: true,
  password: true,
});

export const insertCharacterSchema = createInsertSchema(characters).omit({
  id: true,
  createdAt: true,
});

export const insertAiSettingsSchema = createInsertSchema(aiSettings).omit({
  id: true,
  updatedAt: true,
});

export const insertContentGenerationSchema = createInsertSchema(contentGenerations).omit({
  id: true,
  createdAt: true,
});

export const insertVideoContentSchema = createInsertSchema(videoContents).omit({
  id: true,
  createdAt: true,
});

export const insertVideoStorageAccountSchema = createInsertSchema(videoStorageAccounts).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const insertSchedulerAccountSchema = createInsertSchema(schedulerAccounts).omit({
  id: true,
  rotationDayIndex: true,
  createdAt: true,
  updatedAt: true,
});

export const insertScheduledPostSchema = createInsertSchema(scheduledPosts).omit({
  id: true,
  createdAt: true,
});

export type Product = typeof products.$inferSelect;
export type InsertProduct = z.infer<typeof insertProductSchema>;
export type ProductAnalytics = typeof productAnalytics.$inferSelect;
export type InsertProductAnalytics = z.infer<typeof insertProductAnalyticsSchema>;
export type Settings = typeof settings.$inferSelect;
export type InsertSettings = z.infer<typeof insertSettingsSchema>;
export type InsertUser = z.infer<typeof insertUserSchema>;
export type User = typeof users.$inferSelect;
export type Character = typeof characters.$inferSelect;
export type InsertCharacter = z.infer<typeof insertCharacterSchema>;
export type AiSettings = typeof aiSettings.$inferSelect;
export type InsertAiSettings = z.infer<typeof insertAiSettingsSchema>;
export type ContentGeneration = typeof contentGenerations.$inferSelect;
export type InsertContentGeneration = z.infer<typeof insertContentGenerationSchema>;
export type VideoContent = typeof videoContents.$inferSelect;
export type InsertVideoContent = z.infer<typeof insertVideoContentSchema>;
export type VideoStorageAccount = typeof videoStorageAccounts.$inferSelect;
export type InsertVideoStorageAccount = z.infer<typeof insertVideoStorageAccountSchema>;
export type SchedulerAccount = typeof schedulerAccounts.$inferSelect;
export type InsertSchedulerAccount = z.infer<typeof insertSchedulerAccountSchema>;
export type ScheduledPost = typeof scheduledPosts.$inferSelect;
export type InsertScheduledPost = z.infer<typeof insertScheduledPostSchema>;
export type PostMetric = typeof postMetrics.$inferSelect;
export type InsertPostMetric = typeof postMetrics.$inferInsert;

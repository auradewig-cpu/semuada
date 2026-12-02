import type { SchedulerAccount, VideoContent } from "@shared/schema";
import { ACCOUNT_ID_FIELD } from "../platforms";
import type { SchedulerPlatform, ProviderResults, MetricsSnapshot, ProviderPostsById } from "../types";
import { composePostText, stripAngleCode } from "@root/lib/postText";

// Buffer's GraphQL API. Base URL confirmed against Buffer's own guide:
// GraphQL requests POST directly to https://api.buffer.com (no /graphql
// suffix -- Buffer's API is GraphQL-only, so the root IS the endpoint).
//
// The exact CreatePostInput/PostActionPayload shape below is confirmed via a
// live GraphQL introspection query against this endpoint (2026-08-09), not
// just documentation -- a real scheduler_accounts row's Buffer API key was
// used for a read-only __type query (no post was created; introspection
// can't mutate anything). Confirmed real shape, notably different from
// Buffer's own docs examples in a few places:
//   - channelId (singular), not profileIds (array)
//   - assets: [{ video: { url } }], not media: { type, url }
//   - mode: shareNow | customScheduled (+ dueAt), not a `now` boolean
//   - schedulingType and needsApproval are both required fields
//   - createPost returns a UNION (PostActionPayload), so the result must be
//     selected via inline fragments (`... on X`), not a bare `id` field --
//     this was the exact bug that produced the first real failure ("Cannot
//     query field \"id\" on type \"PostActionPayload\"").
// Not yet confirmed: an actual live createPost call succeeding end-to-end
// (introspection doesn't execute the mutation) -- the next real dispatch is
// the first true test of this.
const BUFFER_GRAPHQL_ENDPOINT = "https://api.buffer.com";

const CREATE_POST_MUTATION = `
  mutation CreatePost($input: CreatePostInput!) {
    createPost(input: $input) {
      __typename
      ... on PostActionSuccess {
        post { id }
      }
      ... on InvalidInputError { message }
      ... on UnauthorizedError { message }
      ... on UnexpectedError { message }
      ... on NotFoundError { message }
      ... on RestProxyError { message }
      ... on LimitReachedError { message }
    }
  }
`;

// Fetches performance numbers for every post this Buffer account sent since
// `since`, in ONE paginated query rather than one call per post.
//
// Confirmed against the live API (2026-08-10): `posts` accepts
// filter.status/filter.dueAt and returns `metrics` inline, so a real account
// with 11 recent posts came back in a single request. Per-post `post(input:)`
// lookups would have meant hundreds of round-trips per sync for the same data.
//
// Note the date comparator is `{ start, end }` -- NOT the `gte`/`lte` shape
// GraphQL APIs usually use, which the schema rejects outright.
// Deliberately NOT filtered to status: sent -- the whole point of reading
// `status`/`error` back is to catch posts that Buffer accepted but never
// managed to publish, and filtering to sent would hide exactly those.
//
// `error` is an object (PostPublishingError), so it needs a subfield
// selection; asking for it as a bare field fails validation outright.
const POSTS_QUERY = `
  query PostsWithMetrics($orgId: OrganizationId!, $since: DateTime!, $after: String) {
    posts(
      input: { organizationId: $orgId, filter: { dueAt: { start: $since } } }
      first: 50
      after: $after
    ) {
      edges {
        node {
          id
          status
          sentAt
          error { message rawError }
          metricsUpdatedAt
          metrics { type value }
        }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
`;

// Buffer reports metrics as a flat list of {type, value} rather than named
// fields, so they're folded into our own shape here. Unmapped types are kept
// in `raw` instead of dropped -- Buffer's enum includes network-specific
// entries (saves, quotes, totalTimeWatched, ...) we don't model as columns.
function toSnapshot(metrics: Array<{ type: string; value: number }>, metricsUpdatedAt: string | null): MetricsSnapshot {
  const byType = new Map(metrics.map((m) => [m.type, m.value]));
  const take = (type: string) => (byType.has(type) ? byType.get(type) : undefined);

  const mapped = new Set(["views", "impressions", "reach", "reactions", "comments", "shares", "saves", "clicks", "follows", "engagementRate"]);
  const raw: Record<string, unknown> = {};
  for (const [type, value] of byType) {
    if (!mapped.has(type)) raw[type] = value;
  }

  return {
    views: take("views"),
    impressions: take("impressions"),
    reach: take("reach"),
    reactions: take("reactions"),
    comments: take("comments"),
    shares: take("shares"),
    saves: take("saves"),
    clicks: take("clicks"),
    follows: take("follows"),
    engagementRate: take("engagementRate"),
    providerUpdatedAt: metricsUpdatedAt ? new Date(metricsUpdatedAt) : undefined,
    raw: Object.keys(raw).length > 0 ? raw : undefined,
  };
}

export async function fetchBufferPosts(account: SchedulerAccount, since: Date): Promise<ProviderPostsById> {
  const results: ProviderPostsById = new Map();
  if (!account.bufferApiKey) return results;

  const call = async (query: string, variables: Record<string, unknown>) => {
    const response = await fetch(BUFFER_GRAPHQL_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${account.bufferApiKey}` },
      body: JSON.stringify({ query, variables }),
    });
    return response.json();
  };

  // The organization id isn't stored on our side -- it belongs to whoever
  // owns the API key, so it's resolved per account rather than assumed.
  const accountRes = await call(`{ account { organizations { id } } }`, {});
  const orgId: string | undefined = accountRes?.data?.account?.organizations?.[0]?.id;
  if (!orgId) return results;

  let after: string | null = null;
  // Bounded so a pagination bug on either side can't spin forever; 20 pages
  // x 50 posts is far beyond what this account volume can produce.
  for (let page = 0; page < 20; page++) {
    const res = await call(POSTS_QUERY, { orgId, since: since.toISOString(), after });
    const connection = res?.data?.posts;
    if (!connection) break;

    for (const edge of connection.edges ?? []) {
      const node = edge?.node;
      if (!node?.id) continue;
      results.set(node.id, {
        // Buffer returns metrics: null until its daily ingestion has run.
        // Kept as null rather than an empty snapshot so the caller can skip
        // it instead of recording a row of zeroes that would be
        // indistinguishable from real "no engagement" data.
        metrics: node.metrics ? toSnapshot(node.metrics, node.metricsUpdatedAt ?? null) : null,
        state: {
          status: node.status,
          // rawError is the underlying cause ("Invalid Credentials"), message
          // is Buffer's user-facing wording -- both are kept because the raw
          // one is what actually identifies the problem.
          errorMessage: node.error ? [node.error.message, node.error.rawError].filter(Boolean).join(" | ") : undefined,
          sentAt: node.sentAt ? new Date(node.sentAt) : undefined,
        },
      });
    }

    if (!connection.pageInfo?.hasNextPage) break;
    after = connection.pageInfo.endCursor;
  }

  return results;
}

// YouTube and Instagram are the only two platforms Buffer rejects without
// platform-specific metadata (confirmed by the first real dispatch's actual
// error text: "YouTube posts require a title., YouTube posts require a
// category." / "Instagram posts require a type (post, story, or reel)."),
// found via the CreatePostInput -> metadata -> {youtube,instagram} nested
// input types (introspected 2026-08-09, same session as the base schema).
// TikTok's metadata is fully optional (title only, no error was raised for
// it), so it's left unset.
const YOUTUBE_TITLE_MAX_LENGTH = 100;
// YouTube's fixed category taxonomy. "26" (Howto & Style) was chosen back when
// every account posted "Perawatan & Kecantikan" content; there are four active
// categories now, so it is a map with 26 as the fallback rather than a
// constant that quietly mislabels three quarters of the uploads.
const YOUTUBE_CATEGORY_BY_CATEGORY: Record<string, string> = {
  "Perawatan & Kecantikan": "26", // Howto & Style
  "Pakaian Wanita": "26", // Howto & Style
  "Pakaian Pria": "26", // Howto & Style
  "Handphone & Aksesoris": "28", // Science & Technology
  Elektronik: "28", // Science & Technology
  "Perlengkapan Rumah": "26", // Howto & Style
};
const YOUTUBE_CATEGORY_FALLBACK = "26";

// YouTube rejects a title outright if it contains a newline or an angle
// bracket, and captions are free text written by the generator -- one of the
// 406 in the pool already carries a newline. Strip rather than let Buffer
// bounce the whole post back over a character nobody chose deliberately.
//
// Built from the caption alone: the buy line lives in its own column and never
// reaches the title, and a leading angle code ("AGL-007") is dropped because a
// title is the first thing a viewer reads.
// Exported for scripts/verify-post-text.ts.
export function youtubeTitle(video: VideoContent): string {
  const cleaned = stripAngleCode(video.caption ?? "", video.angleCode)
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const raw = cleaned || "Video Produk";
  return raw.length > YOUTUBE_TITLE_MAX_LENGTH ? `${raw.slice(0, YOUTUBE_TITLE_MAX_LENGTH - 1)}…` : raw;
}

function metadataForPlatform(platform: SchedulerPlatform, video: VideoContent): Record<string, unknown> | undefined {
  if (platform === "youtube") {
    return {
      youtube: {
        title: youtubeTitle(video),
        categoryId: YOUTUBE_CATEGORY_BY_CATEGORY[video.category] ?? YOUTUBE_CATEGORY_FALLBACK,
      },
    };
  }
  if (platform === "instagram") {
    return { instagram: { type: "reel", shouldShareToFeed: true } };
  }
  return undefined;
}

// scheduledAt omitted -> shareNow (publish immediately; used by the
// "Jadwalkan & Post Sekarang" manual button). scheduledAt provided ->
// customScheduled with dueAt (hand off to Buffer's own scheduler for that
// exact time; used by the daily 01:00 auto-build, so the actual
// publish-moment precision is Buffer's job, not our cron's).
export async function postToBuffer(account: SchedulerAccount, video: VideoContent, platforms: SchedulerPlatform[], scheduledAt?: Date): Promise<ProviderResults> {
  const results: ProviderResults = {};
  if (!account.bufferApiKey) {
    for (const p of platforms) results[p] = { ok: false, error: "Buffer API key belum diisi." };
    return results;
  }

  for (const platform of platforms) {
    // Per platform: TikTok/IG/YouTube get "Link di bio" where Threads and
    // Facebook get the link itself (see lib/postText.ts).
    const text = composePostText(video, platform);
    const channelId = account[ACCOUNT_ID_FIELD[platform]];
    if (!channelId) {
      results[platform] = { ok: false, error: `Account ID ${platform} belum diisi di akun "${account.label}".` };
      continue;
    }
    const metadata = metadataForPlatform(platform, video);
    try {
      const response = await fetch(BUFFER_GRAPHQL_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${account.bufferApiKey}` },
        body: JSON.stringify({
          query: CREATE_POST_MUTATION,
          variables: {
            input: {
              channelId,
              text,
              assets: [{ video: { url: video.videoUrl } }],
              schedulingType: "automatic",
              needsApproval: false,
              ...(metadata ? { metadata } : {}),
              ...(scheduledAt
                ? { mode: "customScheduled", dueAt: scheduledAt.toISOString() }
                : { mode: "shareNow" }),
            },
          },
        }),
      });
      const json = await response.json().catch(() => null);
      if (!response.ok || json?.errors) {
        results[platform] = { ok: false, error: json?.errors?.[0]?.message ?? `HTTP ${response.status}` };
        continue;
      }
      const payload = json?.data?.createPost;
      if (payload?.__typename && payload.__typename !== "PostActionSuccess") {
        results[platform] = { ok: false, error: payload.message ?? `Buffer menolak permintaan (${payload.__typename}).` };
        continue;
      }
      results[platform] = { ok: true, postId: payload?.post?.id };
    } catch (err) {
      results[platform] = { ok: false, error: err instanceof Error ? err.message : "Gagal memanggil Buffer API." };
    }
  }

  return results;
}

import type { HygieneFlag } from "../types";

const SPORTS_PATTERNS: RegExp[] = [
  /\b(nba|nfl|nhl|mlb|ufc|mma|pga|atp|wta|f1|formula\s*1|nascar|wnba|ncaa|ncaab|ncaaf|mls|epl|efl|ucl|uel)\b/i,
  /\b(premier league|champions league|europa league|la liga|serie a|bundesliga|ligue 1|copa del rey|fa cup|carabao cup|world cup|super bowl|stanley cup|world series|march madness|playoffs|finals|grand slam|wimbledon|us open|roland garros)\b/i,
  /\b(lakers|celtics|warriors|knicks|spurs|cavaliers|nuggets|bucks|sixers|clippers|suns|mavericks|rockets|grizzlies|thunder|timberwolves|heat|magic|pacers|hawks|bulls|nets|raptors|pistons|hornets|wizards|blazers|jazz|pelicans|kings|yankees|dodgers|mets|braves|astros|phillies|padres|cubs|red sox|chiefs|eagles|cowboys|ravens|bills|bengals|49ers|lions|packers|steelers|flames|sabres|red wings|bruins|rangers|oilers|panthers|avalanche|maple leafs|canucks|arsenal|chelsea|liverpool|manchester (city|united)|real madrid|barcelona|fc barcelona|bayern munich|psg|juventus|inter milan|ac milan|atletico madrid|tottenham|newcastle|aston villa|borussia dortmund)\b/i,
  /\b(vs\.?|versus)\s+[A-Z][a-z]+.*(win|spread|o\/u|over\/under|moneyline|goals|points|sets|maps)\b/i,
  /^[^?]{2,65}\s+vs\.?\s+[^?]{2,65}$/i,
  /\b(win on 20\d\d-\d\d-\d\d|match winner|first half|1st half|2nd half|total goals|total points|total rebounds|total assists|both teams to score|clean sheet|exact score|correct score|any other score|set winner|map \d+ winner|moneyline|spread:|o\/u \d|over\/under)\b/i,
  /\b(fc|afc|cf|sc)\b.*\b(win|draw|score|spread)\b/i,
];

const SPORTS_SLUG_PREFIX_RE =
  /^(nba|nfl|nhl|mlb|mls|epl|efl|ucl|uel|cdr|cfb|cbb|ncaab|ncaaf|ufc|mma|atp|wta|f1|pga|wnba|lol|cs2|dota|val|laliga|seriea|bundesliga|ligue1)-/i;

const SHORT_CRYPTO_PATTERNS: RegExp[] = [
  /\b(5m|15m|5-min|15-min|5 minute|15 minute|1-hour|hourly|4-hour)\b.*\b(btc|bitcoin|eth|ethereum|sol|solana|xrp|doge|crypto|up or down)\b/i,
  /\b(btc|bitcoin|eth|ethereum|sol|solana|xrp|doge)\b.*\b(up or down|5m|15m|hourly|at \d{1,2}(:\d{2})?\s*(am|pm)|on [a-z]+ \d{1,2} at \d{1,2})\b/i,
  /\b(bitcoin|ethereum|solana|xrp|dogecoin|btc|eth|sol)\s+(above|below|dip to|reach|hit|up or down)\b/i,
  /\bprice of (bitcoin|ethereum|solana|xrp|dogecoin|btc|eth|sol)\b/i,
  /\b(bitcoin|ethereum|solana)\b.*\b(dip to|above|below)\s*\$?\d/i,
];

const MEME_TRIVIA_PATTERNS: RegExp[] = [
  /\belon musk\b.*\b(tweets?|posts?)\b/i,
  /\b(highest|lowest)\s+temperature\s+in\b/i,
  /\b(rainfall|snowfall|weather)\s+in\b/i,
];

const SPORTS_CATEGORIES = new Set([
  "sports",
  "nba",
  "nfl",
  "nhl",
  "mlb",
  "soccer",
  "football",
  "basketball",
  "tennis",
  "ufc",
  "mma",
  "cricket",
  "esports",
  "golf",
  "hockey",
  "baseball",
  "formula 1",
]);

export function classifyMarketHygiene(
  question: string,
  category?: string | null,
  tags?: string[],
  slug?: string | null
): HygieneFlag {
  const catNorm = (category || "").trim().toLowerCase();
  const tagSet = new Set((tags || []).map((t) => t.trim().toLowerCase()));
  const slugNorm = (slug || "").trim().toLowerCase();

  if (SHORT_CRYPTO_PATTERNS.some((re) => re.test(question))) {
    return "SHORT_CRYPTO_PLACEBO_REGIME";
  }
  if (
    SPORTS_CATEGORIES.has(catNorm) ||
    SPORTS_SLUG_PREFIX_RE.test(slugNorm) ||
    Array.from(tagSet).some((t) => SPORTS_CATEGORIES.has(t)) ||
    SPORTS_PATTERNS.some((re) => re.test(question))
  ) {
    return "SPORTS_PLACEBO_REGIME";
  }
  if (MEME_TRIVIA_PATTERNS.some((re) => re.test(question))) {
    return "MEME_TRIVIA_REGIME";
  }
  return "CLEAN";
}

export interface LadderSibling {
  conditionId: string;
  question: string;
  endDateMs: number | null;
}

const DEADLINE_DATE_RE =
  /\b(?:by|before|on)\s+((?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2}(?:,?\s*20\d\d)?|20\d\d-\d\d-\d\d)\b/i;

export function analyzeDateLadder(
  targetConditionId: string,
  siblings: LadderSibling[]
): { ladderRungs: number; ladderRank: number | null; isShortestSufficient: boolean } {
  const withDates = siblings
    .map((s) => {
      const hasDeadlinePhrase = DEADLINE_DATE_RE.test(s.question);
      return {
        ...s,
        isDeadlineRung: hasDeadlinePhrase || siblings.length >= 2,
      };
    })
    .filter((s) => s.endDateMs !== null && Number.isFinite(s.endDateMs));

  const distinctDates = new Set(
    withDates.map((s) => Math.floor((s.endDateMs as number) / 86_400_000))
  );
  if (distinctDates.size < 2) {
    return { ladderRungs: 1, ladderRank: null, isShortestSufficient: false };
  }

  const sorted = [...withDates].sort((a, b) => (a.endDateMs as number) - (b.endDateMs as number));
  const idx = sorted.findIndex(
    (s) => s.conditionId.toLowerCase() === targetConditionId.toLowerCase()
  );
  if (idx === -1) {
    return { ladderRungs: sorted.length, ladderRank: null, isShortestSufficient: false };
  }
  return {
    ladderRungs: sorted.length,
    ladderRank: idx + 1,
    isShortestSufficient: idx === 0,
  };
}

/**
 * Tesla service locations and Tesla Approved Body Shops (TAB) in Thailand —
 * curated seed data (issue #6). Names are ENGLISH ONLY: Tesla publishes no
 * official Thai names, so no transliterations are offered (product decision,
 * 2026-12-01). `nameTh` therefore equals `nameEn`.
 *
 * VERIFICATION LEVELS — every entry names where it was read and how strong
 * that is. Tesla's own site (tesla.com/findus) refuses automated reads and
 * the in-app browser (HTTP 403 from its CDN, re-checked 2026-12-01), so
 * "tesla" below means Tesla's page was read on 2026-11-30 or seen through a
 * search-engine extract of it on 2026-12-01.
 *
 *   The UI labels every entry by this level (src/client/shopLabels.ts):
 *   "Listed by Tesla" or "Tesla Approved Body Shop — stated by the
 *   operator, not confirmed on Tesla's list". Never describe the whole list
 *   as coming from Tesla.
 *
 *   "tesla"            — read off Tesla's own Find Us list.
 *   "tesla-extract"    — Tesla's own Find Us list, via a search-engine
 *                        extract of that page (the page itself was blocked).
 *   "operator-declared" — the operator states it is a Tesla Approved Body
 *                        Shop; corroborated by at least two independent
 *                        sources named below. NOT confirmed on Tesla's list.
 *
 * SERVICE LOCATIONS — Tesla's Find Us service list for Thailand, read
 * 2026-11-30: https://www.tesla.com/findus/list/services/Thailand
 *   1. Tesla Service Phuket - Service Express — Tambon Ko Kaeo, Phuket 83000
 *   2. Tesla Center Ramkhamhaeng, Bangkok — Khet Saphan Sung, Bangkok 10240
 *   3. Tesla Center Rama 5, Nonthaburi — Tambon Bang Khun Kong, Nonthaburi 11130
 * "Tesla (Thailand) Limited (Head Office)" also appeared: an office, excluded.
 *
 * BODY SHOPS
 *   Tesla Body Shop Ramkhamhaeng — Tesla's body-shop list for Thailand
 *   (https://www.tesla.com/en_IE/findus/list/bodyshops/Thailand) shows this
 *   single entry: the same address as Tesla Center Ramkhamhaeng, operated
 *   with MGC-ASIA. It is therefore a SECOND kind on that entry, not a row.
 *
 *   Operator-declared Tesla Approved Body Shops, all named by a licensed
 *   insurance broker's TAB overview (updated 2026-08-08,
 *   https://www.prakanthai.com/en/articles/tesla-approved-body-shop-tab-44)
 *   AND by the operator's own page or posts (URL per entry below):
 *     ACE Auto Service — Rama 2, Srinakarin, Khon Kaen, Phuket
 *     Masterpiece Body Services — Ratchaphruek, Chiang Mai
 *     RIZENIC Body & Paint Specialist — Nawamin 151, Rangsit
 *   "KPT Body Service" (Min Buri) is described as an independent workshop,
 *   not as TAB, and is deliberately absent.
 *
 * PROVINCES of the operator-declared branches come from their addresses.
 * TWO ARE NOT CONFIRMED and therefore carry `province: null` - the UI shows
 * no province for them instead of a guess: ACE Srinakarin (the road runs
 * along the Bangkok / Samut Prakan line) and Masterpiece Ratchaphruek
 * (postcode 11120 is Nakhon Pathom). Set a province only once an address
 * confirms it.
 *
 * RULES: this list is the ONLY source of per-shop public figures. Claims may
 * instead carry "other / not sure" free text, which never creates an entry
 * here and never appears in any public payload. There is no admin endpoint
 * to create or edit shops — curating means editing this file. Re-check each
 * source before extending the list, and update its date.
 *
 * Tags: shops, seed-data, verified, body-shop, tesla-approved, issue-6
 * Model: glm-5.4 (ZCode)
 * Related: src/worker/meta.ts, src/worker/stats/aggregate.ts,
 *          src/worker/claims/schema.ts, src/client/shopLabels.ts, docs/api.md
 */

export type ShopKind = "service" | "body" | "service+body";

export type ShopVerification = "tesla" | "tesla-extract" | "operator-declared";

export interface VerifiedShop {
  /** Stable canonical id (ASCII slug). Claims store this in claims.shop_id. */
  id: string;
  /** English name (the list carries no Thai names; equals nameEn). */
  nameTh: string;
  nameEn: string;
  /** Service centre, body shop, or both on the same site. */
  kind: ShopKind;
  /** How this entry was verified — see the levels in the header. */
  verification: ShopVerification;
  /** Canonical province id from the PROVINCES list in meta.ts, or null
   *  when the province is unconfirmed (never publish a guess). */
  province: string | null;
  /** The page this entry was read on. */
  sourceUrl: string;
  /** ISO date the source was read (yyyy-mm-dd). */
  checkedOn: string;
}

const TESLA_TH_SERVICES =
  "https://www.tesla.com/findus/list/services/Thailand";
const TESLA_TH_BODYSHOPS =
  "https://www.tesla.com/en_IE/findus/list/bodyshops/Thailand";
const PRAKANTHAI_TAB =
  "https://www.prakanthai.com/en/articles/tesla-approved-body-shop-tab-44";

export const VERIFIED_SHOPS: readonly VerifiedShop[] = [
  // ---- Service centres (Tesla's own list) --------------------------------
  {
    id: "tesla-service-phuket-express",
    nameTh: "Tesla Service Phuket - Service Express",
    nameEn: "Tesla Service Phuket - Service Express",
    kind: "service",
    verification: "tesla",
    province: "phuket",
    sourceUrl: TESLA_TH_SERVICES,
    checkedOn: "2026-11-30",
  },
  {
    id: "tesla-center-ramkhamhaeng",
    nameTh: "Tesla Center Ramkhamhaeng, Bangkok",
    nameEn: "Tesla Center Ramkhamhaeng, Bangkok",
    // Tesla's body-shop list names the same site "Tesla Body Shop
    // Ramkhamhaeng, Bangkok" (seen via a search extract of that list).
    kind: "service+body",
    verification: "tesla",
    province: "bangkok",
    sourceUrl: TESLA_TH_BODYSHOPS,
    checkedOn: "2026-12-01",
  },
  {
    id: "tesla-center-rama-5",
    nameTh: "Tesla Center Rama 5, Nonthaburi",
    nameEn: "Tesla Center Rama 5, Nonthaburi",
    kind: "service",
    verification: "tesla",
    province: "nonthaburi",
    sourceUrl: TESLA_TH_SERVICES,
    checkedOn: "2026-11-30",
  },

  // ---- Operator-declared Tesla Approved Body Shops ----------------------
  // ACE Auto Service — own page https://www.ace-autoservice.com and posts
  // tagged #TeslaApprovedBodyShop.
  {
    id: "ace-auto-service-rama-2",
    nameTh: "ACE Auto Service Rama 2",
    nameEn: "ACE Auto Service Rama 2",
    kind: "body",
    verification: "operator-declared",
    province: "bangkok",
    sourceUrl: PRAKANTHAI_TAB,
    checkedOn: "2026-12-01",
  },
  {
    id: "ace-auto-service-srinakarin",
    nameTh: "ACE Auto Service Srinakarin",
    nameEn: "ACE Auto Service Srinakarin",
    kind: "body",
    verification: "operator-declared",
    // Unconfirmed — see header; shown without a province.
    province: null,
    sourceUrl: PRAKANTHAI_TAB,
    checkedOn: "2026-12-01",
  },
  {
    id: "ace-auto-service-khon-kaen",
    nameTh: "ACE Auto Service Khon Kaen",
    nameEn: "ACE Auto Service Khon Kaen",
    kind: "body",
    verification: "operator-declared",
    province: "khon-kaen",
    sourceUrl: "https://www.ace-autoservice.com",
    checkedOn: "2026-12-01",
  },
  {
    id: "ace-auto-service-phuket",
    nameTh: "ACE Auto Service Phuket",
    nameEn: "ACE Auto Service Phuket",
    kind: "body",
    verification: "operator-declared",
    province: "phuket",
    sourceUrl: PRAKANTHAI_TAB,
    checkedOn: "2026-12-01",
  },
  // Masterpiece Body Services — own posts tagged Tesla Approved Body Shop.
  {
    id: "masterpiece-body-services-ratchaphruek",
    nameTh: "Masterpiece Body Services Ratchaphruek",
    nameEn: "Masterpiece Body Services Ratchaphruek",
    kind: "body",
    verification: "operator-declared",
    // Unconfirmed — see header; shown without a province.
    province: null,
    sourceUrl: PRAKANTHAI_TAB,
    checkedOn: "2026-12-01",
  },
  {
    id: "masterpiece-body-services-chiang-mai",
    nameTh: "Masterpiece Body Services Chiang Mai",
    nameEn: "Masterpiece Body Services Chiang Mai",
    kind: "body",
    verification: "operator-declared",
    province: "chiang-mai",
    sourceUrl: PRAKANTHAI_TAB,
    checkedOn: "2026-12-01",
  },
  // RIZENIC Body & Paint Specialist — own site https://rizenic.info.
  {
    id: "rizenic-nawamin-151",
    nameTh: "RIZENIC Body and Paint Nawamin 151",
    nameEn: "RIZENIC Body and Paint Nawamin 151",
    kind: "body",
    verification: "operator-declared",
    province: "bangkok",
    sourceUrl: "https://rizenic.info",
    checkedOn: "2026-12-01",
  },
  {
    id: "rizenic-rangsit",
    nameTh: "RIZENIC Body and Paint Rangsit",
    nameEn: "RIZENIC Body and Paint Rangsit",
    kind: "body",
    verification: "operator-declared",
    province: "pathum-thani",
    sourceUrl: PRAKANTHAI_TAB,
    checkedOn: "2026-12-01",
  },
];

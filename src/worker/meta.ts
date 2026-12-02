/**
 * Bilingual reference data served by GET /api/meta.
 *
 * Shops: the curated list lives in src/worker/shops.ts (issue #6): Tesla's
 * own locations plus operator-declared body shops. Every entry names the
 * page it was read on and its verification level; /api/meta carries both
 * (`kind`, `verification`, `sourceUrl`, `checkedOn`) so the UI can label
 * each entry honestly. SHOPS_SOURCE_CHECKED is true ONLY while every entry
 * has a cited source; if the list is ever replaced by unverified entries,
 * flip it back to false.
 *
 * Tags: meta, i18n, reference-data, shops
 * Model: glm-5.3-flash (ZCode); verified shops glm-5.4 (ZCode)
 * Related: src/worker/shops.ts, src/worker/claims/schema.ts, src/shared/api.ts
 */

import type { MetaItem, MetaResponse, MetaShop } from "../shared/api";
import { VERIFIED_SHOPS } from "./shops";

export const MODELS: MetaItem[] = [
  { id: "model3", en: "Model 3", th: "รุ่น 3" },
  { id: "modely", en: "Model Y/YL", th: "รุ่น Y/YL" },
  { id: "models", en: "Model S", th: "รุ่น S" },
  { id: "modelx", en: "Model X", th: "รุ่น X" },
  { id: "cybertruck", en: "Cybertruck", th: "ไซเบอร์ทรัค" },
  { id: "other", en: "Other model", th: "รุ่นอื่น ๆ" },
];

export const CATEGORIES: MetaItem[] = [
  { id: "accident-collision", en: "Accident / collision", th: "อุบัติเหตุ / ชนกระแทก" },
  { id: "vandalism", en: "Vandalism", th: "ถูกทำลาย" },
  { id: "water-damage", en: "Flood / water damage", th: "น้ำท่วม / เสียหายจากน้ำ" },
  { id: "battery-charging-issue", en: "Battery / charging problem", th: "ปัญหาแบตเตอรี่ / การชาร์จ" },
  { id: "mechanical-failure", en: "Mechanical failure", th: "ชิ้นส่วนชำรุด" },
  { id: "software-electronics", en: "Software / electronics", th: "ซอฟต์แวร์ / อิเล็กทรอนิกส์" },
  { id: "glass-damage", en: "Glass damage", th: "กระจกเสียหาย" },
  { id: "tire-wheel-damage", en: "Tire / wheel damage", th: "ยาง / ล้อเสียหาย" },
  { id: "other", en: "Other reason", th: "เหตุผลอื่น ๆ" },
];

export const PARTS: MetaItem[] = [
  { id: "bumper", en: "Bumper", th: "กันชน" },
  { id: "body-panel", en: "Body panel / paint", th: "แผงตัวถัง / สี" },
  { id: "windshield", en: "Windshield", th: "กระจกหน้า" },
  { id: "glass-roof", en: "Glass roof", th: "หลังคากระจก" },
  { id: "battery", en: "Battery pack", th: "แบตเตอรี่" },
  { id: "drive-unit", en: "Drive unit / motor", th: "ชุดขับเคลื่อน / มอเตอร์" },
  { id: "suspension", en: "Suspension parts", th: "ชิ้นส่วนระบบกันสะเทือน" },
  { id: "wheels-tires", en: "Wheels / tires", th: "ล้อ / ยาง" },
  { id: "charge-port", en: "Charge port", th: "ช่องชาร์จ" },
  { id: "wiring", en: "Wiring", th: "สายไฟ" },
  { id: "sensors-cameras", en: "Sensors / cameras", th: "เซ็นเซอร์ / กล้อง" },
  { id: "lights", en: "Lights", th: "ไฟหน้า / ไฟท้าย" },
  { id: "interior", en: "Interior parts", th: "ชิ้นส่วนภายใน" },
  { id: "other", en: "Other part", th: "อะไหล่อื่น ๆ" },
];

/** All 77 Thai provinces as [id, en, th]. */
const PROVINCE_ROWS: Array<[string, string, string]> = [
  ["bangkok", "Bangkok", "กรุงเทพมหานคร"],
  ["samut-prakan", "Samut Prakan", "สมุทรปราการ"],
  ["nonthaburi", "Nonthaburi", "นนทบุรี"],
  ["pathum-thani", "Pathum Thani", "ปทุมธานี"],
  ["phra-nakhon-si-ayutthaya", "Phra Nakhon Si Ayutthaya", "พระนครศรีอยุทธยา"],
  ["ang-thong", "Ang Thong", "อ่างทอง"],
  ["lopburi", "Lopburi", "ลพบุรี"],
  ["sing-buri", "Sing Buri", "สิงห์บุรี"],
  ["chai-nat", "Chai Nat", "ชัยนาท"],
  ["saraburi", "Saraburi", "สระบุรี"],
  ["chonburi", "Chonburi", "ชลบุรี"],
  ["rayong", "Rayong", "ระยอง"],
  ["chanthaburi", "Chanthaburi", "จันทบุรี"],
  ["trat", "Trat", "ตราด"],
  ["chachoengsao", "Chachoengsao", "ฉะเชิงเทรา"],
  ["prachinburi", "Prachinburi", "ปราจีนบุรี"],
  ["nakhon-nayok", "Nakhon Nayok", "นครนายก"],
  ["sa-kaeo", "Sa Kaeo", "สระแก้ว"],
  ["nakhon-ratchasima", "Nakhon Ratchasima", "นครราชสีมา"],
  ["buri-ram", "Buri Ram", "บุรีรัมย์"],
  ["surin", "Surin", "สุรินทร์"],
  ["si-sa-ket", "Si Sa Ket", "ศรีสะเกษ"],
  ["ubon-ratchathani", "Ubon Ratchathani", "อุบลราชธานี"],
  ["yasothon", "Yasothon", "ยโสธร"],
  ["chaiyaphum", "Chaiyaphum", "ชัยภูมิ"],
  ["amnat-charoen", "Amnat Charoen", "อำนาจเจริญ"],
  ["nong-bua-lam-phu", "Nong Bua Lam Phu", "หนองบัวลำภู"],
  ["khon-kaen", "Khon Kaen", "ขอนแก่น"],
  ["udon-thani", "Udon Thani", "อุดรธานี"],
  ["loei", "Loei", "เลย"],
  ["nong-khai", "Nong Khai", "หนองคาย"],
  ["maha-sarakham", "Maha Sarakham", "มหาสารคาม"],
  ["roi-et", "Roi Et", "ร้อยเอ็ด"],
  ["kalasin", "Kalasin", "กาฬสินธุ์"],
  ["sakon-nakhon", "Sakon Nakhon", "สกลนคร"],
  ["nakhon-phanom", "Nakhon Phanom", "นครพนม"],
  ["mukdahan", "Mukdahan", "มุกดาหาร"],
  ["bueng-kan", "Bueng Kan", "บึงกาฬ"],
  ["chiang-mai", "Chiang Mai", "เชียงใหม่"],
  ["lamphun", "Lamphun", "ลำพูน"],
  ["lampang", "Lampang", "ลำปาง"],
  ["uttaradit", "Uttaradit", "อุตรดิตถ์"],
  ["phrae", "Phrae", "แพร่"],
  ["nan", "Nan", "น่าน"],
  ["phayao", "Phayao", "พะเยา"],
  ["chiang-rai", "Chiang Rai", "เชียงราย"],
  ["mae-hong-son", "Mae Hong Son", "แม่ฮ่องสอน"],
  ["nakhon-sawan", "Nakhon Sawan", "นครสวรรค์"],
  ["uthai-thani", "Uthai Thani", "อุทัยธานี"],
  ["kamphaeng-phet", "Kamphaeng Phet", "กำแพงเพชร"],
  ["tak", "Tak", "ตาก"],
  ["sukhothai", "Sukhothai", "สุโขทัย"],
  ["phitsanulok", "Phitsanulok", "พิษณุโลก"],
  ["phichit", "Phichit", "พิจิตร"],
  ["phetchabun", "Phetchabun", "เพชรบูรณ์"],
  ["ratchaburi", "Ratchaburi", "ราชบุรี"],
  ["kanchanaburi", "Kanchanaburi", "กาญจนบุรี"],
  ["suphan-buri", "Suphan Buri", "สุพรรณบุรี"],
  ["nakhon-pathom", "Nakhon Pathom", "นครปฐม"],
  ["samut-sakhon", "Samut Sakhon", "สมุทรสาคร"],
  ["samut-songkhram", "Samut Songkhram", "สมุทรสงคราม"],
  ["phetchaburi", "Phetchaburi", "เพชรบุรี"],
  ["prachuap-khiri-khan", "Prachuap Khiri Khan", "ประจวบคีรีขันธ์"],
  ["nakhon-si-thammarat", "Nakhon Si Thammarat", "นครศรีธรรมราช"],
  ["krabi", "Krabi", "กระบี่"],
  ["phang-nga", "Phang Nga", "พังงา"],
  ["phuket", "Phuket", "ภูเก็ต"],
  ["surat-thani", "Surat Thani", "สุราษฎร์ธานี"],
  ["chumphon", "Chumphon", "ชุมพร"],
  ["ranong", "Ranong", "ระนอง"],
  ["songkhla", "Songkhla", "สงขลา"],
  ["satun", "Satun", "สตูล"],
  ["trang", "Trang", "ตรัง"],
  ["phatthalung", "Phatthalung", "พัทลุง"],
  ["pattani", "Pattani", "ปัตตานี"],
  ["yala", "Yala", "ยะลา"],
  ["narathiwat", "Narathiwat", "นราธิวาส"],
];

export const PROVINCES: MetaItem[] = PROVINCE_ROWS.map(([id, en, th]) => ({ id, en, th }));

export const MODEL_IDS = new Set(MODELS.map((m) => m.id));
export const CATEGORY_IDS = new Set(CATEGORIES.map((c) => c.id));
export const PART_IDS = new Set(PARTS.map((p) => p.id));
export const PROVINCE_IDS = new Set(PROVINCES.map((p) => p.id));

/**
 * The public shape of the curated list (src/worker/shops.ts): every field
 * of the seed — kind, verification level, source URL and check date
 * included — because the UI must be able to say, per entry, whether Tesla
 * lists it or the operator merely declares it. `province` is null for an
 * entry whose province is unconfirmed. A shop absent from this list can
 * still be recorded via shopOther ("Other / not sure"), whose text stays
 * private and never produces a shop page or a per-shop figure.
 */
export const AUTHORIZED_SHOPS: MetaShop[] = VERIFIED_SHOPS.map((shop) => ({ ...shop }));

export const AUTHORIZED_SHOP_IDS: ReadonlySet<string> = new Set(AUTHORIZED_SHOPS.map((s) => s.id));

/**
 * TRUE: every entry in shops.ts names the page and date it was read, and its
 * verification level (`verification`): read off Tesla's own Find Us list, or
 * an operator-declared Tesla Approved Body Shop corroborated by two
 * independent sources. Tesla's site blocks automated reads, so the body-shop
 * entries are NOT confirmed on Tesla's own list — see the shops.ts header.
 * This is a human attestation, not something code can compute — set it back
 * to false whenever an entry is added without a checked source.
 */
export const SHOPS_SOURCE_CHECKED = true;

/**
 * @param googleClientId validated client id (publicGoogleClientId) or null;
 *   null means sign-in must be treated as unavailable by the frontend.
 * @param turnstileSiteKey validated site key (publicTurnstileSiteKey) or
 *   null; null means guest auth must be treated as unavailable (fail-closed).
 */
export function metaResponse(
  googleClientId: string | null = null,
  turnstileSiteKey: string | null = null,
  sessionTtlDays: number = 30,
): MetaResponse {
  return {
    models: MODELS,
    categories: CATEGORIES,
    parts: PARTS,
    provinces: PROVINCES,
    googleClientId,
    turnstileSiteKey,
    shops: AUTHORIZED_SHOPS,
    shopsSourceChecked: SHOPS_SOURCE_CHECKED,
    sessionTtlDays,
    other: { reasonId: "other", partId: "other", modelId: "other", shopOther: true },
  };
}

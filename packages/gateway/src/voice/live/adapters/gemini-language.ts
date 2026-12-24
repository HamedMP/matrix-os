/**
 * The owner's saved speech language (the start frame's `locale`) → the language
 * Gemini Live documents for `speechConfig.languageCode` (Live API capabilities,
 * "Supported languages", read 2026-12-08). That table lists a bare language subtag
 * for most languages (`de`, `fa`) and a few tags with a region or script.
 *
 * Anything else stays with the provider's own language detection: an undocumented
 * code in the setup message could refuse the whole session.
 */
export interface GeminiSpeechLanguage {
  /** The documented BCP-47 code. */
  code: string;
  /** Its English name, for the system instruction; the owner's raw value never goes there. */
  name: string;
}

const LANGUAGES: ReadonlySet<string> = new Set((
  "af ak sq am ar hy as az eu be bn bs bg my ca ceb hr cs da nl en et fo fil fi fr gl ka de el gu ha he hi hu is id ga it ja kn kk km rw ko ku ky lo lv lt mk ms ml mt mi mr mn ne no nb or om ps fa pl pa qu ro rm ru sr sd si sk sl so st es sw sv tg ta te th tn tr tk uk ur uz vi cy fy wo yo zu"
).split(" "));
const REGIONAL: ReadonlySet<string> = new Set(["en-US", "en-GB", "en-AU", "en-IN", "en-NG", "en-SG", "pt-BR", "pt-PT", "zh-Hans", "zh-Hant"]);
/** Languages the table lists only with a region or script, and English, whose bare form the provider treats as en-US. */
const DEFAULT_TAG: Readonly<Record<string, string>> = { en: "en-US", pt: "pt-BR", zh: "zh-Hans" };
const TRADITIONAL_CHINESE_REGIONS: ReadonlySet<string> = new Set(["TW", "HK", "MO"]);
/** The contract's locale shape (`VoiceClientFrameSchema` start frame); checked again here, at the provider boundary. */
const LOCALE = /^([a-z]{2,3})(?:-([A-Za-z0-9]{2,8}))?$/;

const languageNames = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" });

function subtagCase(subtag: string): string {
  if (/^[A-Za-z]{4}$/.test(subtag)) return `${subtag[0]!.toUpperCase()}${subtag.slice(1).toLowerCase()}`;
  return subtag.toUpperCase();
}

function documentedCode(language: string, subtag: string | undefined): string | null {
  if (subtag) {
    const tag = `${language}-${subtagCase(subtag)}`;
    if (REGIONAL.has(tag)) return tag;
    if (language === "zh" && TRADITIONAL_CHINESE_REGIONS.has(subtag.toUpperCase())) return "zh-Hant";
  }
  // A region the provider has no entry for falls back to the language.
  return DEFAULT_TAG[language] ?? (LANGUAGES.has(language) ? language : null);
}

/** Null for no locale, `auto`, a malformed value, or a language the provider does not document. */
export function geminiSpeechLanguage(locale: string | undefined): GeminiSpeechLanguage | null {
  const match = locale ? LOCALE.exec(locale) : null;
  if (!match) return null;
  const code = documentedCode(match[1]!, match[2]);
  if (!code) return null;
  const name = languageNames.of(code);
  return name ? { code, name } : null;
}

/**
 * Models documented to take `speechConfig.languageCode`. Other models choose the
 * language themselves and are told it in the system instruction only.
 */
export function geminiModelTakesLanguageCode(model: string): boolean {
  return /^gemini-(?:4|3\.8)-live(?:-|$)/.test(model);
}

/** The instruction line every model gets; it carries the language's name, never the owner's raw value. */
export function geminiLanguageInstruction(language: GeminiSpeechLanguage): string {
  return `The owner's speech language is ${language.name}. Expect ${language.name} and reply in ${language.name}, unless they clearly speak to you in another language.`;
}

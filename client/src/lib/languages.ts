export const LANGUAGES = [
  { code: 'hi-IN', native: 'हिन्दी', english: 'Hindi' },
  { code: 'ta-IN', native: 'தமிழ்', english: 'Tamil' },
  { code: 'te-IN', native: 'తెలుగు', english: 'Telugu' },
  { code: 'bn-IN', native: 'বাংলা', english: 'Bengali' },
  { code: 'kn-IN', native: 'ಕನ್ನಡ', english: 'Kannada' },
  { code: 'ml-IN', native: 'മലയാളം', english: 'Malayalam' },
  { code: 'mr-IN', native: 'मराठी', english: 'Marathi' },
  { code: 'gu-IN', native: 'ગુજરાતી', english: 'Gujarati' },
  { code: 'pa-IN', native: 'ਪੰਜਾਬੀ', english: 'Punjabi' },
  { code: 'od-IN', native: 'ଓଡ଼ିଆ', english: 'Odia' },
  { code: 'en-IN', native: 'English', english: 'English' },
] as const

export type LangCode = (typeof LANGUAGES)[number]['code']

export function isLangCode(value: unknown): value is LangCode {
  return typeof value === 'string' && LANGUAGES.some((l) => l.code === value)
}

export function langInfo(code: string | null | undefined) {
  return LANGUAGES.find((l) => l.code === code) ?? null
}

export function nativeName(code: string | null | undefined): string {
  return langInfo(code)?.native ?? code ?? ''
}

/** HTML lang attribute value, so the browser picks the right font for each script. */
export function htmlLang(code: string | null | undefined): string {
  return code ? code.split('-')[0] : ''
}

/**
 * Lines to read aloud while recording the voice sample. Any speech works for
 * cloning; a ready script just stops people freezing up.
 */
export const VOICE_SCRIPTS: Record<LangCode, string> = {
  'en-IN':
    'Hello! This is my voice. I am recording it so my family can hear me in their own language. Today I am thinking of everyone at home, and I hope we talk soon.',
  'hi-IN':
    'नमस्ते! यह मेरी आवाज़ है। यह इसलिए रिकॉर्ड हो रही है ताकि मेरा परिवार मुझे अपनी भाषा में सुन सके। आज मुझे घर की बहुत याद आ रही है।',
  'ta-IN':
    'வணக்கம்! இது என் குரல். என் குடும்பம் என்னை அவர்கள் மொழியில் கேட்க வேண்டும் என்று இதைப் பதிவு செய்கிறேன். இன்று வீட்டை நினைத்துக்கொண்டிருக்கிறேன்.',
  'te-IN':
    'నమస్కారం! ఇది నా గొంతు. నా కుటుంబం నన్ను వారి భాషలో వినాలని ఇది రికార్డ్ చేస్తున్నాను. ఈ రోజు ఇంట్లో అందరినీ గుర్తు చేసుకుంటున్నాను.',
  'bn-IN':
    'নমস্কার! এটা আমার গলা। আমি এটা রেকর্ড করছি যাতে আমার পরিবার আমাকে তাদের নিজের ভাষায় শুনতে পায়। আজ বাড়ির সবার কথা খুব মনে পড়ছে।',
  'kn-IN':
    'ನಮಸ್ಕಾರ! ಇದು ನನ್ನ ಧ್ವನಿ. ನನ್ನ ಕುಟುಂಬ ನನ್ನನ್ನು ಅವರ ಭಾಷೆಯಲ್ಲಿ ಕೇಳಲಿ ಎಂದು ಇದನ್ನು ರೆಕಾರ್ಡ್ ಮಾಡುತ್ತಿದ್ದೇನೆ. ಇವತ್ತು ಮನೆಯವರೆಲ್ಲರ ನೆನಪಾಗುತ್ತಿದೆ.',
  'ml-IN':
    'നമസ്കാരം! ഇത് എന്റെ ശബ്ദമാണ്. എന്റെ കുടുംബത്തിന് എന്നെ അവരുടെ ഭാഷയിൽ കേൾക്കാനാണ് ഇത് റെക്കോർഡ് ചെയ്യുന്നത്. ഇന്ന് വീട്ടിലുള്ള എല്ലാവരെയും ഓർക്കുന്നു.',
  'mr-IN':
    'नमस्कार! हा माझा आवाज आहे. माझ्या कुटुंबाला मला त्यांच्या भाषेत ऐकता यावं म्हणून मी हे रेकॉर्ड करत आहे. आज घरच्या सगळ्यांची खूप आठवण येत आहे.',
  'gu-IN':
    'નમસ્તે! આ મારો અવાજ છે. મારો પરિવાર મને તેમની ભાષામાં સાંભળી શકે એટલે હું આ રેકોર્ડ કરું છું. આજે ઘરના બધાની ખૂબ યાદ આવે છે.',
  'pa-IN':
    'ਸਤ ਸ੍ਰੀ ਅਕਾਲ! ਇਹ ਮੇਰੀ ਆਵਾਜ਼ ਹੈ। ਇਹ ਇਸ ਲਈ ਰਿਕਾਰਡ ਹੋ ਰਹੀ ਹੈ ਤਾਂ ਜੋ ਮੇਰਾ ਪਰਿਵਾਰ ਮੈਨੂੰ ਆਪਣੀ ਬੋਲੀ ਵਿੱਚ ਸੁਣ ਸਕੇ। ਅੱਜ ਘਰ ਦੀ ਬਹੁਤ ਯਾਦ ਆ ਰਹੀ ਹੈ।',
  'od-IN':
    'ନମସ୍କାର! ଏହା ମୋର ସ୍ୱର। ମୋ ପରିବାର ମୋତେ ସେମାନଙ୍କ ଭାଷାରେ ଶୁଣିପାରିବେ ବୋଲି ମୁଁ ଏହା ରେକର୍ଡ କରୁଛି। ଆଜି ଘରର ସମସ୍ତଙ୍କୁ ବହୁତ ମନେପଡୁଛି।',
}

/**
 * Landing-page demo call: languages, Indian voices and the scripted conversation.
 * Used by the API (real call TwiML) and the dashboard (in-browser simulation).
 * Translations should be reviewed by native speakers before a large launch.
 */
export const DEMO_LANGUAGES = ['en-IN', 'hi-IN', 'hinglish', 'mr-IN', 'gu-IN', 'bn-IN', 'ta-IN', 'te-IN', 'kn-IN', 'ml-IN'] as const;
export type DemoLanguage = (typeof DEMO_LANGUAGES)[number];

export interface DemoLanguageInfo {
  code: DemoLanguage;
  /** English name. */
  label: string;
  /** Name in the language itself. */
  native: string;
  /** BCP-47 tag for speech (browser) and speech recognition (Twilio). */
  speechLang: string;
  /** Twilio <Say> voice: Indian neural / WaveNet voices. */
  twilioVoice: string;
}

export const DEMO_LANGUAGE_INFO: Record<DemoLanguage, DemoLanguageInfo> = {
  'en-IN': { code: 'en-IN', label: 'English (India)', native: 'English', speechLang: 'en-IN', twilioVoice: 'Polly.Kajal-Neural' },
  'hi-IN': { code: 'hi-IN', label: 'Hindi', native: 'हिन्दी', speechLang: 'hi-IN', twilioVoice: 'Polly.Kajal-Neural' },
  hinglish: { code: 'hinglish', label: 'Hinglish', native: 'Hinglish', speechLang: 'hi-IN', twilioVoice: 'Polly.Kajal-Neural' },
  'mr-IN': { code: 'mr-IN', label: 'Marathi', native: 'मराठी', speechLang: 'mr-IN', twilioVoice: 'Google.mr-IN-Wavenet-A' },
  'gu-IN': { code: 'gu-IN', label: 'Gujarati', native: 'ગુજરાતી', speechLang: 'gu-IN', twilioVoice: 'Google.gu-IN-Wavenet-A' },
  'bn-IN': { code: 'bn-IN', label: 'Bengali', native: 'বাংলা', speechLang: 'bn-IN', twilioVoice: 'Google.bn-IN-Wavenet-A' },
  'ta-IN': { code: 'ta-IN', label: 'Tamil', native: 'தமிழ்', speechLang: 'ta-IN', twilioVoice: 'Google.ta-IN-Wavenet-A' },
  'te-IN': { code: 'te-IN', label: 'Telugu', native: 'తెలుగు', speechLang: 'te-IN', twilioVoice: 'Google.te-IN-Standard-A' },
  'kn-IN': { code: 'kn-IN', label: 'Kannada', native: 'ಕನ್ನಡ', speechLang: 'kn-IN', twilioVoice: 'Google.kn-IN-Wavenet-A' },
  'ml-IN': { code: 'ml-IN', label: 'Malayalam', native: 'മലയാളം', speechLang: 'ml-IN', twilioVoice: 'Google.ml-IN-Wavenet-A' },
};

/**
 * Agent lines (greet, q1..q3, close) and sample lead answers (a1..a3, shown in the
 * browser simulation; on a real call the visitor answers). `{name}` is replaced.
 */
export interface DemoScript {
  greet: string;
  q1: string;
  a1: string;
  q2: string;
  a2: string;
  q3: string;
  a3: string;
  close: string;
}

export const DEMO_SCRIPTS: Record<DemoLanguage, DemoScript> = {
  'en-IN': {
    greet: "Namaste {name}! I'm Asha, an AI voice assistant from AI Call Sathi. This is the demo call you asked for — imagine you've just enquired about a new flat.",
    q1: 'Which city or area are you looking in?',
    a1: 'Pune, near Baner.',
    q2: 'Great choice! And roughly what budget do you have in mind?',
    a2: 'Around 80 lakh.',
    q3: 'Perfect. Would you like a site visit this Saturday or Sunday?',
    a3: 'Saturday morning.',
    close: "Done — I've noted Saturday morning. In a real setup I would now book it on your calendar, send a WhatsApp confirmation and update your CRM. That's AI Call Sathi: AI agents that call, qualify and book your leads. Our team will contact you soon. Thank you, goodbye!",
  },
  'hi-IN': {
    greet: 'नमस्ते {name}! मैं आशा हूँ, AI Call Sathi की AI वॉइस असिस्टेंट। यह आपकी माँगी हुई डेमो कॉल है — मान लीजिए आपने अभी एक नए फ्लैट के बारे में पूछताछ की है।',
    q1: 'आप किस शहर या इलाके में घर देख रहे हैं?',
    a1: 'नोएडा, सेक्टर 150 के पास।',
    q2: 'बहुत बढ़िया! और आपका बजट लगभग कितना है?',
    a2: 'लगभग 80 लाख।',
    q3: 'बढ़िया। क्या आप इस शनिवार या रविवार को साइट विज़िट करना चाहेंगे?',
    a3: 'शनिवार सुबह।',
    close: 'हो गया — मैंने शनिवार सुबह नोट कर लिया है। असली सेटअप में मैं अब इसे आपके कैलेंडर में बुक करती, WhatsApp पर कन्फ़र्मेशन भेजती और आपका CRM अपडेट करती। यही है AI Call Sathi: AI एजेंट जो आपके लीड्स को कॉल, क्वालिफ़ाई और बुक करते हैं। हमारी टीम जल्द ही आपसे संपर्क करेगी। धन्यवाद!',
  },
  hinglish: {
    greet: 'नमस्ते {name}! मैं Asha हूँ, AI Call Sathi की AI voice assistant। ये आपकी demo call है — imagine कीजिए आपने अभी एक new flat के बारे में enquiry की है।',
    q1: 'आप कौन सी city या area में property देख रहे हैं?',
    a1: 'Mumbai, Thane side.',
    q2: 'Great choice! और आपका budget roughly कितना है?',
    a2: 'लगभग 80 lakh.',
    q3: 'Perfect. क्या आप इस Saturday या Sunday को site visit करना चाहेंगे?',
    a3: 'Saturday morning.',
    close: 'Done — मैंने Saturday morning note कर लिया है। Real setup में मैं अब इसे आपके calendar पर book करती, WhatsApp confirmation भेजती और CRM update करती। यही है AI Call Sathi — AI agents जो आपके leads को call, qualify और book करते हैं। हमारी team जल्दी आपसे contact करेगी। Thank you!',
  },
  'mr-IN': {
    greet: 'नमस्कार {name}! मी आशा, AI Call Sathi ची AI व्हॉइस असिस्टंट. ही तुम्ही मागितलेली डेमो कॉल आहे — समजा तुम्ही नुकतीच एका नवीन फ्लॅटबद्दल चौकशी केली आहे.',
    q1: 'तुम्ही कोणत्या शहरात किंवा भागात घर शोधत आहात?',
    a1: 'पुणे, बाणेरजवळ.',
    q2: 'छान! आणि तुमचे बजेट साधारण किती आहे?',
    a2: 'साधारण ८० लाख.',
    q3: 'उत्तम. तुम्हाला या शनिवारी किंवा रविवारी साइट व्हिजिट करायला आवडेल का?',
    a3: 'शनिवारी सकाळी.',
    close: 'झालं — मी शनिवारी सकाळची नोंद केली आहे. खऱ्या सेटअपमध्ये मी आता ते तुमच्या कॅलेंडरवर बुक करेन, WhatsApp वर कन्फर्मेशन पाठवेन आणि तुमचा CRM अपडेट करेन. हेच AI Call Sathi आहे: तुमच्या लीड्सना कॉल, क्वालिफाय आणि बुक करणारे AI एजंट. आमची टीम लवकरच तुमच्याशी संपर्क साधेल. धन्यवाद!',
  },
  'gu-IN': {
    greet: 'નમસ્તે {name}! હું આશા છું, AI Call Sathi ની AI વૉઇસ આસિસ્ટન્ટ. આ તમે માંગેલી ડેમો કૉલ છે — ધારો કે તમે હમણાં જ એક નવા ફ્લેટ વિશે પૂછપરછ કરી છે.',
    q1: 'તમે કયા શહેર કે વિસ્તારમાં ઘર શોધી રહ્યા છો?',
    a1: 'અમદાવાદ, SG હાઇવે પાસે.',
    q2: 'સરસ! અને તમારું બજેટ આશરે કેટલું છે?',
    a2: 'આશરે 80 લાખ.',
    q3: 'બરાબર. શું તમે આ શનિવાર કે રવિવારે સાઇટ વિઝિટ કરવા માંગો છો?',
    a3: 'શનિવારે સવારે.',
    close: 'થઈ ગયું — મેં શનિવાર સવાર નોંધી લીધું છે. વાસ્તવિક સેટઅપમાં હું હવે તેને તમારા કૅલેન્ડર પર બુક કરીશ, WhatsApp પર કન્ફર્મેશન મોકલીશ અને તમારો CRM અપડેટ કરીશ. આ જ છે AI Call Sathi: AI એજન્ટ જે તમારા લીડ્સને કૉલ, ક્વોલિફાય અને બુક કરે છે. અમારી ટીમ ટૂંક સમયમાં તમારો સંપર્ક કરશે. આભાર!',
  },
  'bn-IN': {
    greet: 'নমস্কার {name}! আমি আশা, AI Call Sathi-এর AI ভয়েস অ্যাসিস্ট্যান্ট। এটি আপনার চাওয়া ডেমো কল — ধরে নিন আপনি এইমাত্র একটি নতুন ফ্ল্যাট সম্পর্কে খোঁজ নিয়েছেন।',
    q1: 'আপনি কোন শহরে বা এলাকায় বাড়ি খুঁজছেন?',
    a1: 'কলকাতা, নিউ টাউনের কাছে।',
    q2: 'দারুণ! আর আপনার বাজেট মোটামুটি কত?',
    a2: 'প্রায় ৮০ লাখ।',
    q3: 'চমৎকার। আপনি কি এই শনিবার বা রবিবার সাইট ভিজিট করতে চান?',
    a3: 'শনিবার সকালে।',
    close: 'হয়ে গেছে — আমি শনিবার সকাল নোট করে নিয়েছি। আসল সেটআপে আমি এখন এটি আপনার ক্যালেন্ডারে বুক করতাম, WhatsApp-এ কনফার্মেশন পাঠাতাম এবং আপনার CRM আপডেট করতাম। এটাই AI Call Sathi: AI এজেন্ট যারা আপনার লিডদের কল, কোয়ালিফাই এবং বুক করে। আমাদের টিম শীঘ্রই আপনার সঙ্গে যোগাযোগ করবে। ধন্যবাদ!',
  },
  'ta-IN': {
    greet: 'வணக்கம் {name}! நான் ஆஷா, AI Call Sathi-இன் AI குரல் உதவியாளர். இது நீங்கள் கேட்ட டெமோ அழைப்பு — நீங்கள் இப்போதுதான் ஒரு புதிய ஃப்ளாட் பற்றி விசாரித்ததாக நினைத்துக்கொள்ளுங்கள்.',
    q1: 'நீங்கள் எந்த நகரத்தில் அல்லது பகுதியில் வீடு தேடுகிறீர்கள்?',
    a1: 'சென்னை, OMR அருகில்.',
    q2: 'அருமை! உங்கள் பட்ஜெட் தோராயமாக எவ்வளவு?',
    a2: 'சுமார் 80 லட்சம்.',
    q3: 'நல்லது. இந்த சனிக்கிழமை அல்லது ஞாயிற்றுக்கிழமை சைட் விசிட் செய்ய விரும்புகிறீர்களா?',
    a3: 'சனிக்கிழமை காலை.',
    close: 'முடிந்தது — சனிக்கிழமை காலையைக் குறித்துக்கொண்டேன். உண்மையான அமைப்பில், நான் இப்போது இதை உங்கள் காலெண்டரில் புக் செய்து, WhatsApp-இல் உறுதிப்படுத்தல் அனுப்பி, உங்கள் CRM-ஐப் புதுப்பிப்பேன். இதுதான் AI Call Sathi: உங்கள் லீட்களை அழைத்து, தகுதிப்படுத்தி, புக் செய்யும் AI ஏஜெண்ட்கள். எங்கள் குழு விரைவில் உங்களைத் தொடர்புகொள்ளும். நன்றி!',
  },
  'te-IN': {
    greet: 'నమస్కారం {name}! నేను ఆశ, AI Call Sathi యొక్క AI వాయిస్ అసిస్టెంట్. ఇది మీరు అడిగిన డెమో కాల్ — మీరు ఇప్పుడే ఒక కొత్త ఫ్లాట్ గురించి విచారించారని అనుకోండి.',
    q1: 'మీరు ఏ నగరంలో లేదా ప్రాంతంలో ఇల్లు చూస్తున్నారు?',
    a1: 'హైదరాబాద్, గచ్చిబౌలి దగ్గర.',
    q2: 'చాలా బాగుంది! మీ బడ్జెట్ సుమారు ఎంత?',
    a2: 'సుమారు 80 లక్షలు.',
    q3: 'బాగుంది. ఈ శనివారం లేదా ఆదివారం సైట్ విజిట్ చేయాలనుకుంటున్నారా?',
    a3: 'శనివారం ఉదయం.',
    close: 'అయిపోయింది — శనివారం ఉదయం నోట్ చేసుకున్నాను. నిజమైన సెటప్‌లో, నేను ఇప్పుడు దీన్ని మీ క్యాలెండర్‌లో బుక్ చేసి, WhatsApp లో కన్ఫర్మేషన్ పంపి, మీ CRM ను అప్‌డేట్ చేస్తాను. ఇదే AI Call Sathi: మీ లీడ్స్‌కు కాల్ చేసి, క్వాలిఫై చేసి, బుక్ చేసే AI ఏజెంట్లు. మా టీమ్ త్వరలో మిమ్మల్ని సంప్రదిస్తుంది. ధన్యవాదాలు!',
  },
  'kn-IN': {
    greet: 'ನಮಸ್ಕಾರ {name}! ನಾನು ಆಶಾ, AI Call Sathi ನ AI ವಾಯ್ಸ್ ಅಸಿಸ್ಟೆಂಟ್. ಇದು ನೀವು ಕೇಳಿದ ಡೆಮೋ ಕಾಲ್ — ನೀವು ಈಗಷ್ಟೇ ಹೊಸ ಫ್ಲಾಟ್ ಬಗ್ಗೆ ವಿಚಾರಿಸಿದ್ದೀರಿ ಎಂದು ಕಲ್ಪಿಸಿಕೊಳ್ಳಿ.',
    q1: 'ನೀವು ಯಾವ ನಗರದಲ್ಲಿ ಅಥವಾ ಪ್ರದೇಶದಲ್ಲಿ ಮನೆ ಹುಡುಕುತ್ತಿದ್ದೀರಿ?',
    a1: 'ಬೆಂಗಳೂರು, ವೈಟ್‌ಫೀಲ್ಡ್ ಹತ್ತಿರ.',
    q2: 'ತುಂಬಾ ಚೆನ್ನಾಗಿದೆ! ನಿಮ್ಮ ಬಜೆಟ್ ಸುಮಾರು ಎಷ್ಟು?',
    a2: 'ಸುಮಾರು 80 ಲಕ್ಷ.',
    q3: 'ಒಳ್ಳೆಯದು. ಈ ಶನಿವಾರ ಅಥವಾ ಭಾನುವಾರ ಸೈಟ್ ವಿಸಿಟ್ ಮಾಡಲು ಬಯಸುತ್ತೀರಾ?',
    a3: 'ಶನಿವಾರ ಬೆಳಿಗ್ಗೆ.',
    close: 'ಆಯಿತು — ಶನಿವಾರ ಬೆಳಿಗ್ಗೆಯನ್ನು ಗುರುತಿಸಿಕೊಂಡಿದ್ದೇನೆ. ನಿಜವಾದ ಸೆಟಪ್‌ನಲ್ಲಿ, ನಾನು ಈಗ ಇದನ್ನು ನಿಮ್ಮ ಕ್ಯಾಲೆಂಡರ್‌ನಲ್ಲಿ ಬುಕ್ ಮಾಡಿ, WhatsApp ನಲ್ಲಿ ದೃಢೀಕರಣ ಕಳುಹಿಸಿ, ನಿಮ್ಮ CRM ಅನ್ನು ಅಪ್‌ಡೇಟ್ ಮಾಡುತ್ತೇನೆ. ಇದೇ AI Call Sathi: ನಿಮ್ಮ ಲೀಡ್‌ಗಳಿಗೆ ಕಾಲ್ ಮಾಡಿ, ಕ್ವಾಲಿಫೈ ಮಾಡಿ, ಬುಕ್ ಮಾಡುವ AI ಏಜೆಂಟ್‌ಗಳು. ನಮ್ಮ ತಂಡ ಶೀಘ್ರದಲ್ಲೇ ನಿಮ್ಮನ್ನು ಸಂಪರ್ಕಿಸುತ್ತದೆ. ಧನ್ಯವಾದಗಳು!',
  },
  'ml-IN': {
    greet: 'നമസ്കാരം {name}! ഞാൻ ആശ, AI Call Sathi-ന്റെ AI വോയ്‌സ് അസിസ്റ്റന്റ്. ഇത് നിങ്ങൾ ആവശ്യപ്പെട്ട ഡെമോ കോൾ ആണ് — നിങ്ങൾ ഇപ്പോൾ ഒരു പുതിയ ഫ്ലാറ്റിനെക്കുറിച്ച് അന്വേഷിച്ചു എന്ന് കരുതുക.',
    q1: 'നിങ്ങൾ ഏത് നഗരത്തിലോ പ്രദേശത്തോ ആണ് വീട് നോക്കുന്നത്?',
    a1: 'കൊച്ചി, കാക്കനാടിന് അടുത്ത്.',
    q2: 'നല്ലത്! നിങ്ങളുടെ ബജറ്റ് ഏകദേശം എത്രയാണ്?',
    a2: 'ഏകദേശം 80 ലക്ഷം.',
    q3: 'കൊള്ളാം. ഈ ശനിയാഴ്ചയോ ഞായറാഴ്ചയോ സൈറ്റ് വിസിറ്റ് ചെയ്യാൻ ആഗ്രഹിക്കുന്നുണ്ടോ?',
    a3: 'ശനിയാഴ്ച രാവിലെ.',
    close: 'കഴിഞ്ഞു — ശനിയാഴ്ച രാവിലെ ഞാൻ കുറിച്ചുവെച്ചിട്ടുണ്ട്. യഥാർത്ഥ സജ്ജീകരണത്തിൽ, ഞാൻ ഇപ്പോൾ ഇത് നിങ്ങളുടെ കലണ്ടറിൽ ബുക്ക് ചെയ്യുകയും WhatsApp-ൽ സ്ഥിരീകരണം അയക്കുകയും നിങ്ങളുടെ CRM അപ്‌ഡേറ്റ് ചെയ്യുകയും ചെയ്യും. ഇതാണ് AI Call Sathi: നിങ്ങളുടെ ലീഡുകളെ വിളിക്കുകയും യോഗ്യത പരിശോധിക്കുകയും ബുക്ക് ചെയ്യുകയും ചെയ്യുന്ന AI ഏജന്റുമാർ. ഞങ്ങളുടെ ടീം ഉടൻ നിങ്ങളെ ബന്ധപ്പെടും. നന്ദി!',
  },
};

/** Ordered conversation for a language, with the visitor's name filled in. */
export function demoConversation(lang: DemoLanguage, name: string): Array<{ who: 'agent' | 'lead'; text: string }> {
  const s = DEMO_SCRIPTS[lang];
  const greet = s.greet.replace('{name}', name.trim() || (lang === 'en-IN' ? 'there' : '')).replace(/\s+!/, '!');
  return [
    { who: 'agent', text: greet },
    { who: 'agent', text: s.q1 },
    { who: 'lead', text: s.a1 },
    { who: 'agent', text: s.q2 },
    { who: 'lead', text: s.a2 },
    { who: 'agent', text: s.q3 },
    { who: 'lead', text: s.a3 },
    { who: 'agent', text: s.close },
  ];
}

export type DemoCallStatus = 'otp_sent' | 'verified' | 'calling' | 'in_progress' | 'completed' | 'failed' | 'simulated';

export interface DemoCallConfigDTO {
  /** off = production server whose live demo line is not set up yet (no simulated demo in production). */
  mode: 'simulated' | 'live' | 'off';
  languages: Array<Pick<DemoLanguageInfo, 'code' | 'label' | 'native'>>;
  consentText: string;
}

export interface DemoCallStartedDTO {
  requestId: string;
  /** Secret for this browser to read the request's status. */
  token: string;
  phoneMasked: string;
  expiresAt: string;
  /** Simulated mode only: the code is shown on screen instead of sent by SMS. */
  devCode?: string;
}

export interface DemoCallStatusDTO {
  status: DemoCallStatus;
  mode: 'simulated' | 'live';
  language: DemoLanguage;
  error: string | null;
}

export interface AdminDemoCallDTO {
  id: string;
  name: string | null;
  phone: string;
  language: DemoLanguage;
  status: DemoCallStatus;
  mode: 'simulated' | 'live';
  error: string | null;
  createdAt: string;
  completedAt: string | null;
}

/**
 * Voice prompt scripts (docs/SCORING_AND_ALERTS.md §8). Pre-recorded clips in
 * public/audio/{lang}/{key}.mp3 are preferred; this text drives the browser TTS fallback.
 * Kannada: to be written and recorded by a native speaker. Until then Kannada falls back to
 * English audio. Do not machine-translate safety prompts.
 */
import type { Language } from '../types';

export type PromptKey =
  | 'l1_drowsy'
  | 'l1_distracted'
  | 'l1_harsh'
  | 'l1_speeding'
  | 'l2_alarm'
  | 'l3_rest'
  | 'l4_countdown'
  | 'face_missing'
  | 'calib_face'
  | 'calib_stop'
  | 'calib_done'
  | 'l1_rash'
  | 'l1_phone'
  | 'break_soon'
  | 'break_now'
  | 'break_personal'
  | 'sleep_short'
  | 'risky_hour';

export const PROMPTS: Record<'en' | 'hi', Record<PromptKey, string>> = {
  en: {
    l1_drowsy: 'You seem tired. Stay alert.',
    l1_distracted: 'Eyes on the road, please.',
    l1_harsh: 'Please drive smoothly.',
    l1_speeding: 'You are over the speed limit.',
    l2_alarm: "Wake up! Press I'm OK.",
    l3_rest: 'Take a break. Please stop at the next safe place.',
    l4_countdown: "Alerting your family in 10 seconds. Press I'm OK to cancel.",
    face_missing: "I can't see your face. Please look at the road and check the phone camera.",
    calib_face: 'Please face the road.',
    calib_stop: 'Please stop the car to calibrate.',
    calib_done: 'Calibration done. Drive safely.',
    l1_rash: 'Rash driving. Slow down and drive calmly.',
    l1_phone: "Please don't use the phone while driving.",
    break_soon: 'You are getting tired. Plan a break in the next 15 minutes.',
    break_now: 'Time for a break. Please stop at the next safe place and rest.',
    break_personal: 'On past trips you got tired around this time. Plan a break soon.',
    sleep_short:
      'You slept less than 5 hours. Your crash risk is about four times higher. Take extra breaks.',
    risky_hour: 'You often get tired at this time of day. Stay extra alert.',
  },
  hi: {
    l1_drowsy: 'आप थके हुए लग रहे हैं। सतर्क रहें।',
    l1_distracted: 'कृपया सड़क पर ध्यान दें।',
    l1_harsh: 'कृपया आराम से गाड़ी चलाएँ।',
    l1_speeding: 'आप गति सीमा से तेज़ चल रहे हैं।',
    l2_alarm: "जागिए! 'मैं ठीक हूँ' दबाइए।",
    l3_rest: 'थोड़ा आराम कीजिए। अगली सुरक्षित जगह पर रुकिए।',
    l4_countdown: "10 सेकंड में आपके परिवार को सूचना भेजी जाएगी। रद्द करने के लिए 'मैं ठीक हूँ' दबाइए।",
    face_missing: 'मुझे आपका चेहरा नहीं दिख रहा। कृपया सड़क की ओर देखें और फ़ोन का कैमरा जाँचें।',
    calib_face: 'कृपया सड़क की ओर देखें।',
    calib_stop: 'कैलिब्रेट करने के लिए कृपया गाड़ी रोकें।',
    calib_done: 'कैलिब्रेशन पूरा हुआ। सुरक्षित चलाएँ।',
    l1_rash: 'लापरवाह ड्राइविंग। धीमे चलें और आराम से गाड़ी चलाएँ।',
    l1_phone: 'गाड़ी चलाते समय फ़ोन का इस्तेमाल न करें।',
    break_soon: 'आप थकने लगे हैं। अगले 15 मिनट में रुकने की योजना बनाइए।',
    break_now: 'अब आराम का समय है। अगली सुरक्षित जगह पर रुककर आराम कीजिए।',
    break_personal: 'पिछली यात्राओं में आप लगभग इसी समय थकने लगे थे। जल्द ही रुकने की योजना बनाइए।',
    sleep_short: 'आप 5 घंटे से कम सोए हैं। दुर्घटना का खतरा लगभग चार गुना है। ज़्यादा बार आराम कीजिए।',
    risky_hour: 'दिन के इस समय आप अक्सर थक जाते हैं। ज़्यादा सतर्क रहें।',
  },
};

export const SPEECH_LANG: Record<Language, string> = { en: 'en-IN', hi: 'hi-IN', kn: 'kn-IN' };

export function promptText(lang: Language, key: PromptKey): { text: string; lang: string } {
  if (lang === 'hi') return { text: PROMPTS.hi[key], lang: SPEECH_LANG.hi };
  return { text: PROMPTS.en[key], lang: SPEECH_LANG.en };
}

export const LANGUAGE_NAMES: Record<Language, string> = { en: 'English', hi: 'हिन्दी', kn: 'ಕನ್ನಡ' };

export const EVENT_LABELS: Record<string, string> = {
  long_blink: 'Long blink',
  microsleep: 'Microsleep',
  yawn: 'Yawning',
  head_nod: 'Head nod',
  look_away: 'Looking away',
  face_lost: 'Face not visible',
  harsh_brake: 'Harsh braking',
  rapid_accel: 'Rapid acceleration',
  sharp_turn: 'Sharp turn',
  swerve: 'Swerving',
  speeding: 'Speeding',
  rash_driving: 'Rash driving',
  phone_use: 'Phone use while moving',
  lane_weave: 'Lane weaving',
  break_reminder: 'Break reminder',
};

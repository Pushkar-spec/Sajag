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
  | 'trend_rest'
  | 'calib_face'
  | 'calib_stop'
  | 'calib_done'
  | 'calib_eyes_closed'
  | 'calib_mouth_open';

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
    trend_rest:
      'Your fatigue indicators have been increasing. Please consider taking a break at a safe place.',
    calib_face: 'Please face the road.',
    calib_stop: 'Please stop the car to calibrate.',
    calib_done: 'Calibration done. Drive safely.',
    calib_eyes_closed: 'Now close your eyes and keep them closed until you hear the next instruction.',
    calib_mouth_open:
      'Open your eyes. Now open your mouth wide, like a yawn, and hold it until you hear the next instruction.',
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
    // Needs review by a native speaker before any pilot.
    trend_rest: 'आपकी थकान के संकेत बढ़ रहे हैं। कृपया किसी सुरक्षित जगह पर रुककर आराम करने पर विचार करें।',
    calib_face: 'कृपया सड़क की ओर देखें।',
    calib_stop: 'कैलिब्रेट करने के लिए कृपया गाड़ी रोकें।',
    calib_done: 'कैलिब्रेशन पूरा हुआ। सुरक्षित चलाएँ।',
    // Draft Hindi for the iPhone TrueDepth calibration: to be checked by a native speaker.
    calib_eyes_closed: 'अब अपनी आँखें बंद करें और अगला निर्देश सुनने तक बंद रखें।',
    calib_mouth_open: 'आँखें खोलें। अब जम्हाई की तरह मुँह पूरा खोलें और अगला निर्देश सुनने तक खुला रखें।',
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
};

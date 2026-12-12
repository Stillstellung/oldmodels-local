import definitions from '../../../services/workers/media-presets.json' with {type: 'json'};

type Profile = {
  medium: 'audio' | 'video';
  textLimit: number;
  fields: Record<string, {min: number; max: number} | {values: number[]}>;
  chinese?: boolean;
};
const profiles = definitions.models as Record<string, Profile>;

// Numeric and text limits are shared by server admission and the Python workers.
export function mediaRequest(value: unknown, medium: Profile['medium']) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid media request.');
  const request = value as Record<string, unknown>;
  const model = request.model;
  if (typeof model !== 'string' || !Object.hasOwn(profiles, model) || profiles[model].medium !== medium) {
    throw Error('Choose a supported model.');
  }
  const profile = profiles[model];
  const expected = ['model', 'text', 'seed', ...Object.keys(profile.fields)];
  if (Object.keys(request).length !== expected.length || expected.some(key => !Object.hasOwn(request, key))) {
    throw Error('Unexpected media parameters.');
  }
  const text = request.text;
  if (typeof text !== 'string' || !text.trim() || Array.from(text).length > profile.textLimit ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff]/u.test(text)) {
    throw Error(`Enter up to ${profile.textLimit} characters.`);
  }
  if (profile.chinese && (!/[\u3400-\u9fff]/.test(text) || /[\r\n\t]/.test(text))) {
    throw Error('Original CogVideo needs a single line of Simplified Chinese text.');
  }
  if (!Number.isInteger(request.seed) || Number(request.seed)<0 || Number(request.seed)>4294967295) {
    throw Error('Use a whole-number seed from 0 to 4294967295.');
  }
  for (const [name, rule] of Object.entries(profile.fields)) {
    const v = request[name];
    if (typeof v !== 'number' || !Number.isFinite(v) ||
      ('values' in rule ? !rule.values.includes(v) : v < rule.min || v > rule.max)) {
      throw Error(`Invalid ${name}.`);
    }
  }
  return {...request, model, text:profile.chinese ? text.trim() : text};
}

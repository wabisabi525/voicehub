export const manualVoiceLimit = 50;
export const voiceIdLimit = 200;
export const voiceNameLimit = 80;

export function manualVoices(library, provider, mode) {
  const entries = library?.[`${provider}:${mode}`];
  return Array.isArray(entries) ? entries.filter((entry) => typeof entry?.id === 'string' && entry.id) : [];
}

export function putManualVoice(entries, value, label, model = '') {
  const id = value.trim();
  const name = label.trim();
  if (!id || id.length > voiceIdLimit) throw Error(`请输入 1–${voiceIdLimit} 个字符的音色 ID 或文件名`);
  if (name.length > voiceNameLimit) throw Error(`音色名称最多 ${voiceNameLimit} 个字符`);
  const next = entries.filter((voice) => voice.id !== id);
  if (next.length >= manualVoiceLimit) throw Error(`此接入方式最多保存 ${manualVoiceLimit} 个个人音色`);
  return [...next, { id, name: name || id, ...(model && { model }) }];
}

export function detectCosyVoiceModel(id, models) {
  return models.find((model) => id.startsWith(`${model}-`)) || '';
}

export function mergeVoiceLibrary(saved, remote) {
  const cloud = new Map(remote.map((entry) => [entry.id, entry]));
  const local = saved.map((entry) => ({ ...cloud.get(entry.id), ...entry }));
  const savedIds = new Set(saved.map(({ id }) => id));
  return [...local, ...[...cloud.values()].filter(({ id }) => !savedIds.has(id))];
}

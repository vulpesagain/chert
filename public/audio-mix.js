export const DJ_DUCK_GAIN = 0.30;

export function musicTargetGain(masterVolume, isDjSpeaking, duckGain = DJ_DUCK_GAIN) {
  const master = Math.max(0, Math.min(1, Number(masterVolume) || 0));
  const duck = Math.max(0, Math.min(1, Number(duckGain) || 0));
  return master * (isDjSpeaking ? duck : 1);
}

export function rampAudioVolume(audio, target, durationMs = 650) {
  if (!audio) return;
  const safeTarget = Math.max(0, Math.min(1, Number(target) || 0));
  if (audio.__yoyoyoVolumeFrame) cancelAnimationFrame(audio.__yoyoyoVolumeFrame);
  const start = Math.max(0, Math.min(1, Number(audio.volume) || 0));
  if (Math.abs(start - safeTarget) < 0.005 || durationMs <= 0) {
    audio.volume = safeTarget;
    audio.__yoyoyoVolumeFrame = null;
    return;
  }
  const startedAt = performance.now();
  const duration = Math.max(50, Number(durationMs) || 650);
  const step = (now) => {
    const progress = Math.min(1, Math.max(0, (now - startedAt) / duration));
    // Smoothstep avoids an abrupt perceptible level change at either end.
    const eased = progress * progress * (3 - 2 * progress);
    audio.volume = start + (safeTarget - start) * eased;
    if (progress < 1) audio.__yoyoyoVolumeFrame = requestAnimationFrame(step);
    else audio.__yoyoyoVolumeFrame = null;
  };
  audio.__yoyoyoVolumeFrame = requestAnimationFrame(step);
}

/**
 * Synthesized Web Audio panic alarm + Browser Notification helper.
 * Plays an attention chime repeatedly while any alert remains ACTIVE,
 * and emits browser notifications for unacknowledged alerts.
 */
class AlertNotifier {
  constructor() {
    this.audioCtx = null;
    this.intervalId = null;
    this.muted = false;
    this.notifiedAlertIds = new Set();
  }

  unlockAudio() {
    if (!this.audioCtx && typeof window !== 'undefined') {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) {
        this.audioCtx = new Ctx();
      }
    }
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
  }

  async requestNotificationPermission() {
    if (typeof Notification === 'undefined') return 'unsupported';
    if (Notification.permission === 'default') {
      try {
        return await Notification.requestPermission();
      } catch {
        return Notification.permission;
      }
    }
    return Notification.permission;
  }

  playToneBurst() {
    if (this.muted) return;
    this.unlockAudio();
    if (!this.audioCtx || this.audioCtx.state !== 'running') return;

    const now = this.audioCtx.currentTime;
    const freqs = [880, 1174.66, 880];
    freqs.forEach((freq, idx) => {
      const osc = this.audioCtx.createOscillator();
      const gain = this.audioCtx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now + idx * 0.16);
      gain.gain.setValueAtTime(0.001, now + idx * 0.16);
      gain.gain.exponentialRampToValueAtTime(0.18, now + idx * 0.16 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.16 + 0.14);
      osc.connect(gain);
      gain.connect(this.audioCtx.destination);
      osc.start(now + idx * 0.16);
      osc.stop(now + idx * 0.16 + 0.15);
    });
  }

  syncActiveAlerts(activeAlerts) {
    const unacked = activeAlerts.filter((a) => a.status === 'ACTIVE');

    if (unacked.length > 0) {
      if (!this.intervalId) {
        this.playToneBurst();
        this.intervalId = setInterval(() => this.playToneBurst(), 3500);
      }

      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        for (const alert of unacked) {
          if (!this.notifiedAlertIds.has(alert.id)) {
            this.notifiedAlertIds.add(alert.id);
            try {
              new Notification(`PANIC ALERT: ${alert.studentName || alert.deviceId}`, {
                body: `Device ${alert.deviceId} triggered an active emergency alert.`,
                tag: `ssd-alert-${alert.id}`,
                requireInteraction: true,
              });
            } catch {
              // Ignore notification errors in restricted contexts
            }
          }
        }
      }
    } else {
      this.stopSound();
    }
  }

  setMuted(muted) {
    this.muted = muted;
    if (muted) {
      this.stopSound();
    }
  }

  stopSound() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }
}

export const alertNotifier = new AlertNotifier();

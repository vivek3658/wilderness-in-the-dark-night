// High-Precision GPS Engine:
// - Inverse-variance accuracy weighting to suppress Wi-Fi/IP coarse spikes on laptops
// - Heading & speed estimation
// - Calibration offset support for mixed Laptop + Phone nearby testing

import { haversineM, isSpeedTamper } from '../utils/geo.js';

export class GpsPrecisionFilter {
  constructor() {
    this.smoothedPos = null;
    this.bestAccuracy = Infinity;
    this.lastAcceptedTs = 0;
    this.offsetLat = 0;
    this.offsetLng = 0;
    this.calibrated = false;
  }

  reset() {
    this.smoothedPos = null;
    this.bestAccuracy = Infinity;
    this.lastAcceptedTs = 0;
  }

  setCalibrationOffset(targetPos, currentRawPos) {
    if (!targetPos || !currentRawPos) return false;
    this.offsetLat = targetPos[0] - currentRawPos[0];
    this.offsetLng = targetPos[1] - currentRawPos[1];
    this.calibrated = true;
    this.smoothedPos = [currentRawPos[0] + this.offsetLat, currentRawPos[1] + this.offsetLng];
    return true;
  }

  clearCalibration() {
    this.offsetLat = 0;
    this.offsetLng = 0;
    this.calibrated = false;
    this.reset();
  }

  /**
   * Filters a raw browser Geolocation fix and returns:
   * { accepted, pos, rawPos, accuracy, isCoarse, tamper, reason }
   */
  ingest({ lat, lng, accuracy = 30, heading = null, speed = null, ts = Date.now() }, maxSpeedMps = 14) {
    const rawPos = [lat, lng];
    const adjustedPos = this.calibrated
      ? [lat + this.offsetLat, lng + this.offsetLng]
      : rawPos;

    const acc = Number.isFinite(accuracy) && accuracy > 0 ? accuracy : 50;
    const isCoarse = acc > 55 && !this.calibrated;

    // Reject noisy coarse Wi-Fi/IP jumps if we already have a much finer GPS lock
    if (this.smoothedPos && this.bestAccuracy <= 25 && acc > 75 && ts - this.lastAcceptedTs < 20000) {
      return {
        accepted: false,
        pos: this.smoothedPos,
        rawPos,
        accuracy: acc,
        isCoarse,
        tamper: false,
        reason: 'coarse_spike_rejected'
      };
    }

    const tamper = this.smoothedPos
      ? isSpeedTamper(this.smoothedPos, this.lastAcceptedTs, adjustedPos, ts, maxSpeedMps, acc)
      : false;

    if (!this.smoothedPos) {
      this.smoothedPos = adjustedPos;
      this.bestAccuracy = acc;
      this.lastAcceptedTs = ts;
    } else {
      const dist = haversineM(this.smoothedPos, adjustedPos);
      // Dead-zone filter for tiny sub-1.2m stationary jitter when accuracy > 8m
      if (dist < 1.2 && acc > 8 && ts - this.lastAcceptedTs < 2500) {
        return {
          accepted: true,
          pos: this.smoothedPos,
          rawPos,
          accuracy: acc,
          heading,
          speed,
          isCoarse,
          tamper: false
        };
      }

      // Inverse-variance alpha weighting: crisp GPS (3-8m) responds rapidly (~0.75-0.9),
      // noisy fixes (30-50m) smooth gently (~0.25-0.4)
      const alpha = acc <= 8 ? 0.85 : acc <= 20 ? 0.65 : acc <= 45 ? 0.42 : 0.25;
      this.smoothedPos = [
        this.smoothedPos[0] + (adjustedPos[0] - this.smoothedPos[0]) * alpha,
        this.smoothedPos[1] + (adjustedPos[1] - this.smoothedPos[1]) * alpha
      ];
      this.bestAccuracy = Math.min(this.bestAccuracy, acc);
      this.lastAcceptedTs = ts;
    }

    return {
      accepted: true,
      pos: this.smoothedPos,
      rawPos,
      accuracy: acc,
      heading: Number.isFinite(heading) ? heading : null,
      speed: Number.isFinite(speed) ? speed : null,
      isCoarse,
      calibrated: this.calibrated,
      tamper
    };
  }
}

export function formatAccuracyBadge(accuracy, calibrated = false) {
  if (calibrated) {
    return { text: 'CALIBRATED', level: 'volt' };
  }
  if (!Number.isFinite(accuracy) || accuracy >= 900) {
    return { text: 'GPS WAIT', level: 'muted' };
  }
  const m = Math.round(accuracy);
  if (m <= 15) return { text: `GPS ±${m}m`, level: 'volt' };
  if (m <= 50) return { text: `GPS ±${m}m`, level: 'warn' };
  return { text: `COARSE ±${m}m`, level: 'danger' };
}

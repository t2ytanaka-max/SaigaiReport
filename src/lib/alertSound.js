/**
 * 外部音声ファイルを使わずにオフラインでも鳴らせる緊急通知音ユーティリティ
 * （Web Audio API を使用）
 */

let audioCtx = null;

function getAudioContext() {
    if (typeof window === 'undefined') return null;
    if (!audioCtx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return null;
        audioCtx = new AudioCtx();
    }
    return audioCtx;
}

/**
 * ブラウザの自動再生制限を解除するため、AudioContextを準備・再開する
 */
export function unlockAlertAudio() {
    try {
        const ctx = getAudioContext();
        if (!ctx) return false;
        if (ctx.state === 'suspended') {
            ctx.resume().catch(() => {});
        }
        return ctx.state === 'running';
    } catch {
        return false;
    }
}

/**
 * 最初のクリックやキー操作で自動的に音声再生を許可状態にするリスナーを登録する
 */
export function registerAudioUnlockListeners() {
    if (typeof window === 'undefined') return () => {};

    const handleGesture = () => {
        unlockAlertAudio();
    };

    window.addEventListener('pointerdown', handleGesture, { passive: true });
    window.addEventListener('keydown', handleGesture, { passive: true });

    return () => {
        window.removeEventListener('pointerdown', handleGesture);
        window.removeEventListener('keydown', handleGesture);
    };
}

function scheduleTone(ctx, freq, startTime, duration, volume, waveType = 'triangle') {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = waveType;
    osc.frequency.setValueAtTime(freq, startTime);

    const safeVolume = Math.max(0.05, Math.min(1, Number(volume) || 0.8)) * 0.25;
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.exponentialRampToValueAtTime(safeVolume, startTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(startTime);
    osc.stop(startTime + duration + 0.02);
}

/**
 * 通知種別に応じたチャイム音を再生する
 * @param {'report' | 'live' | 'test'} type
 * @param {number} volume 0.0 〜 1.0
 * @returns {boolean} 再生を開始できた場合 true、ブラウザ制限でブロックされた場合 false
 */
export function playAlertSound(type = 'report', volume = 0.8) {
    try {
        const ctx = getAudioContext();
        if (!ctx) return false;

        if (ctx.state === 'suspended') {
            ctx.resume().catch(() => {});
            // 自動再生制限により即座に鳴らせない場合は呼び出し元で再試行ボタンを出せるようfalseを返す
            if (ctx.state !== 'running') {
                return false;
            }
        }

        const now = ctx.currentTime + 0.02;

        if (type === 'live') {
            // LIVE配信開始：高めの3連アラート音を2回
            for (let repeat = 0; repeat < 2; repeat++) {
                const base = now + repeat * 0.62;
                scheduleTone(ctx, 1046, base, 0.14, volume, 'triangle');
                scheduleTone(ctx, 1318, base + 0.16, 0.14, volume, 'triangle');
                scheduleTone(ctx, 1568, base + 0.32, 0.22, volume, 'sine');
            }
        } else if (type === 'test') {
            // 確認音：短く心地よい2音チャイム
            scheduleTone(ctx, 880, now, 0.14, volume, 'sine');
            scheduleTone(ctx, 1318, now + 0.15, 0.22, volume, 'sine');
        } else {
            // 新着災害報告：聞き取りやすい防災チャイム風2連トーンを2回
            for (let repeat = 0; repeat < 2; repeat++) {
                const base = now + repeat * 0.55;
                scheduleTone(ctx, 880, base, 0.18, volume, 'triangle');
                scheduleTone(ctx, 1175, base + 0.2, 0.26, volume, 'sine');
            }
        }

        return true;
    } catch (err) {
        console.warn('通知音の再生に失敗しました:', err);
        return false;
    }
}

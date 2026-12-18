import markerIcon2x from 'leaflet/dist/images/marker-icon-2x.png';
import markerIcon from 'leaflet/dist/images/marker-icon.png';
import markerShadow from 'leaflet/dist/images/marker-shadow.png';

// 国土地理院の標準地図タイル設定（日本の消防活動・最大ズーム18対応）
export const GSI_TILE_URL = 'https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png';
export const GSI_TILE_ATTRIBUTION = '&copy; <a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noreferrer">国土地理院</a>';
export const MAP_TILE_CACHE_NAME = 'omura-gsi-map-tiles-v1';

// 大村市全域をカバーする緯度・経度範囲と詳細ズームレベル（11〜16）
const OMURA_BOUNDS = {
    minLat: 32.855,
    maxLat: 33.010,
    minLng: 129.905,
    maxLng: 130.055,
};
const OMURA_ZOOM_LEVELS = [11, 12, 13, 14, 15, 16];
const MAX_DETAIL_ZOOM_LEVELS = [16, 17, 18];

/**
 * Leafletのデフォルトピン画像をローカル同梱アセットに設定する（外部CDN依存の排除）
 */
export function setupLocalLeafletIcons(L) {
    if (!L?.Icon?.Default) return;
    delete L.Icon.Default.prototype._getIconUrl;
    L.Icon.Default.mergeOptions({
        iconRetinaUrl: markerIcon2x,
        iconUrl: markerIcon,
        shadowUrl: markerShadow,
    });
}

function latLngToTile(lat, lng, zoom) {
    const n = Math.pow(2, zoom);
    const x = Math.floor(((lng + 180) / 360) * n);
    const latRad = (lat * Math.PI) / 180;
    const y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);
    return { x, y };
}

function buildTileUrlsForBounds(bounds, zoomLevels) {
    const urls = [];
    for (const zoom of zoomLevels) {
        const nw = latLngToTile(bounds.maxLat, bounds.minLng, zoom);
        const se = latLngToTile(bounds.minLat, bounds.maxLng, zoom);
        for (let x = nw.x; x <= se.x; x++) {
            for (let y = nw.y; y <= se.y; y++) {
                urls.push(`https://cyberjapandata.gsi.go.jp/xyz/std/${zoom}/${x}/${y}.png`);
            }
        }
    }
    return urls;
}

/**
 * 大村市全域（詳細レベル：ズーム11〜16）の事前ダウンロード対象タイルURL一覧を生成する
 */
export function getOmuraTileUrls() {
    return buildTileUrlsForBounds(OMURA_BOUNDS, OMURA_ZOOM_LEVELS);
}

/**
 * 指定地点の周辺約2.5km四方を最大詳細レベル（家屋レベル：ズーム16〜18）で保存するURL一覧を生成する
 */
export function getMaxDetailTileUrls(centerLat, centerLng) {
    const latDelta = 0.011;
    const lngDelta = 0.013;
    const bounds = {
        minLat: centerLat - latDelta,
        maxLat: centerLat + latDelta,
        minLng: centerLng - lngDelta,
        maxLng: centerLng + lngDelta,
    };
    return buildTileUrlsForBounds(bounds, MAX_DETAIL_ZOOM_LEVELS);
}

/**
 * 現在端末にキャッシュされている地図タイルの枚数を取得する
 */
export async function getCachedTileCount() {
    if (typeof window === 'undefined' || !('caches' in window)) return 0;
    try {
        const cache = await caches.open(MAP_TILE_CACHE_NAME);
        const keys = await cache.keys();
        return keys.length;
    } catch (err) {
        console.warn('キャッシュ済み地図タイル数の取得に失敗しました:', err);
        return 0;
    }
}

/**
 * 保存済みのオフライン地図キャッシュをすべて削除する
 */
export async function clearOfflineMapCache() {
    if (typeof window === 'undefined' || !('caches' in window)) return false;
    try {
        return await caches.delete(MAP_TILE_CACHE_NAME);
    } catch (err) {
        console.warn('地図キャッシュの削除に失敗しました:', err);
        return false;
    }
}

/**
 * 共通の地図タイル並列ダウンロード処理（中断シグナル対応）
 */
export async function downloadTileUrls(urls, onProgress, signal) {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
        throw new Error('オフラインのため地図をダウンロードできません。電波の良い場所で実行してください。');
    }
    if (typeof window === 'undefined' || !('caches' in window)) {
        throw new Error('お使いのブラウザはオフライン地図キャッシュに対応していません。');
    }

    const total = urls.length;
    const cache = await caches.open(MAP_TILE_CACHE_NAME);

    let completed = 0;
    let failed = 0;
    const missingUrls = [];

    // すでにキャッシュ済みのタイルはスキップ
    for (const url of urls) {
        if (signal?.aborted) {
            const cachedCount = await getCachedTileCount();
            return { total, completed, failed, cancelled: true, cachedCount };
        }
        const existing = await cache.match(url, { ignoreVary: true });
        if (existing) {
            completed += 1;
        } else {
            missingUrls.push(url);
        }
    }

    if (onProgress) {
        onProgress({ completed, total, failed });
    }

    // 8並列で効率よくダウンロードしてキャッシュへ保存
    const BATCH_SIZE = 8;
    for (let i = 0; i < missingUrls.length; i += BATCH_SIZE) {
        if (signal?.aborted) {
            const cachedCount = await getCachedTileCount();
            return { total, completed, failed, cancelled: true, cachedCount };
        }

        const batch = missingUrls.slice(i, i + BATCH_SIZE);
        await Promise.all(
            batch.map(async (url) => {
                if (signal?.aborted) return;
                try {
                    let response;
                    try {
                        response = await fetch(url, { mode: 'cors', signal });
                    } catch (err) {
                        if (err?.name === 'AbortError' || signal?.aborted) return;
                        response = await fetch(url, { mode: 'no-cors', signal });
                    }
                    if (response && (response.ok || response.type === 'opaque')) {
                        await cache.put(url, response.clone());
                    } else {
                        failed += 1;
                    }
                } catch (err) {
                    if (err?.name === 'AbortError' || signal?.aborted) return;
                    failed += 1;
                } finally {
                    if (!signal?.aborted) {
                        completed += 1;
                    }
                }
            })
        );

        if (onProgress && !signal?.aborted) {
            onProgress({ completed, total, failed });
        }
    }

    const cachedCount = await getCachedTileCount();
    return { total, completed, failed, cancelled: Boolean(signal?.aborted), cachedCount };
}

/**
 * 大村市全域の地図タイル（詳細レベル：ズーム11〜16）を事前ダウンロードする
 */
export async function downloadOmuraOfflineMap(onProgress, signal) {
    const urls = getOmuraTileUrls();
    return downloadTileUrls(urls, onProgress, signal);
}

/**
 * 現在の地図中心周辺（約2.5km四方）を最大詳細レベル（家屋レベル：ズーム16〜18）で保存する
 */
export async function downloadAreaMaxDetailMap(centerLat, centerLng, onProgress, signal) {
    const urls = getMaxDetailTileUrls(centerLat, centerLng);
    return downloadTileUrls(urls, onProgress, signal);
}

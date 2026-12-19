const GAS_SCORE_URL = 'https://script.google.com/macros/s/AKfycbzOW4o28khST882CrUb01kpzf60hw2LeSy-CJIAT9PV4Tm5_PTNycs2_rirAcUzFoK5/exec';
const LOCAL_KEY = 'memory_game_scores_v1';

function saveLocalScore(name, score, level, grid) {
  const cleanName = (name || 'ゲスト').trim().slice(0, 20) || 'ゲスト';
  const db = JSON.parse(localStorage.getItem(LOCAL_KEY) || '{}');
  const prev = db[cleanName] || { bestScore: -Infinity, bestLevel: 1, count: 0 };

  db[cleanName] = {
    name: cleanName,
    bestScore: Math.max(prev.bestScore, score),
    bestLevel: Math.max(prev.bestLevel, level),
    grid,
    count: prev.count + 1,
    updatedAt: new Date().toISOString()
  };
  localStorage.setItem(LOCAL_KEY, JSON.stringify(db));
  return Object.values(db).sort((a, b) => b.bestScore - a.bestScore);
}

async function submitSharedScore(name, score, level, grid) {
  const cleanName = (name || 'ゲスト').trim().slice(0, 20) || 'ゲスト';
  const localList = saveLocalScore(cleanName, score, level, grid);

  try {
    const res = await fetch(GAS_SCORE_URL, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ name: cleanName, score, level, grid })
    });
    if (!res.ok) throw new Error('POST HTTP ' + res.status);
    const data = await res.json();
    if (data.ok && Array.isArray(data.rankings)) return data.rankings;
    throw new Error(data.error || 'POST response invalid');
  } catch (postErr) {
    try {
      const params = new URLSearchParams({
        action: 'submit',
        name: cleanName,
        score: String(score),
        level: String(level),
        grid: String(grid || '')
      });
      const resGet = await fetch(`${GAS_SCORE_URL}?${params.toString()}`, { redirect: 'follow' });
      if (!resGet.ok) throw new Error('GET HTTP ' + resGet.status);
      const dataGet = await resGet.json();
      if (dataGet.ok && Array.isArray(dataGet.rankings)) return dataGet.rankings;
    } catch (getErr) {
      console.warn('共有ランキング送信失敗（ローカル保存のみ反映）:', postErr, getErr);
    }
    return localList;
  }
}

async function fetchSharedRanking(limit = 20) {
  try {
    const res = await fetch(`${GAS_SCORE_URL}?limit=${limit}`, { redirect: 'follow' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    return data.ok ? data.rankings : [];
  } catch (err) {
    console.warn('共有ランキング取得失敗:', err);
    const db = JSON.parse(localStorage.getItem(LOCAL_KEY) || '{}');
    return Object.values(db).sort((a, b) => b.bestScore - a.bestScore).slice(0, limit);
  }
}

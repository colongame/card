const GAS_SCORE_URL = 'https://script.google.com/macros/s/AKfycbxtpzAfiqNbruxjhoHes2_TZSEdgyVXI9FAf9E7S4n-CWclk42F7ALLnh4e1o4D8xoZvA/exec';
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
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ name: cleanName, score, level, grid })
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    return data.ok ? data.rankings : localList;
  } catch (err) {
    console.warn('共有ランキング送信失敗（ローカル保存のみ反映）:', err);
    return localList;
  }
}

async function fetchSharedRanking(limit = 20) {
  try {
    const res = await fetch(`${GAS_SCORE_URL}?limit=${limit}`);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    return data.ok ? data.rankings : [];
  } catch (err) {
    console.warn('共有ランキング取得失敗:', err);
    const db = JSON.parse(localStorage.getItem(LOCAL_KEY) || '{}');
    return Object.values(db).sort((a, b) => b.bestScore - a.bestScore).slice(0, limit);
  }
}

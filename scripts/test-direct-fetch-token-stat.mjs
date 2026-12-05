import fetch from 'node-fetch';

async function testDirectFetch() {
  const mint = 'Goh4ZhFavJoGEr2reYTUowARLdbLyLBjX63mbiZHRcSv';
  const url = `https://gmgn.ai/api/v1/token_stat/sol/${mint}`;
  
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'application/json'
      }
    });
    console.log('Direct fetch status:', res.status);
    const data = await res.json();
    console.log('Direct fetch data:', data);
  } catch (e) {
    console.log('Direct fetch error:', e.message);
  }
}

testDirectFetch();

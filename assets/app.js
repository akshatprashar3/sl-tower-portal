const SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbwjvhbrH_qkwcRRkUMilxv_Fiy1AdwnSw8_uAOkSyxocOD1K3-2D5PBlYFT8d7mcxreiQ/exec';

async function apiPost(action, payload = {}) {
  const res = await fetch(SCRIPT_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ action, ...payload })
  });
  return await res.json();
}

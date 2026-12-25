// One-shot probe: fire a ~45k-token chat completion at the local LM Studio
// endpoint to see whether the engine survives a protocol-sized prompt
// (isolates the live-run crash from the rest of the system).
const tokens = [];
for (let i = 0; i < 2400; i += 1) {
  tokens.push(`测量点 ${i}：温度 ${(180 + (i % 50) / 10).toFixed(1)} °C，压力 ${(4.2 - (i % 30) / 100).toFixed(2)} bar，转速 ${(2980 + (i % 15)).toFixed(0)} rpm，电流 ${(42 + (i % 7) / 10).toFixed(1)} A。`);
}
const prompt = `${tokens.join('\n')}\n\n以上是产线趋势数据。请只回复"已收到"。`;
console.log(`probe prompt chars: ${prompt.length}`);
const model = process.argv[2] || 'google/gemma-4-12b-qat';
console.log('probe model:', model);
const res = await fetch('http://127.0.0.1:1234/v1/chat/completions', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    model,
    messages: [{ role: 'user', content: prompt }],
    max_tokens: 8,
    stream: false,
  }),
});
console.log('status:', res.status);
const body = await res.text();
console.log('reply:', body.slice(0, 300));

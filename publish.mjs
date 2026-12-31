// 소식 파일을 검사하고, 잠가서 today.bin으로 올린다.
// 쓰는 법: SEEN_KEY=비밀값 node publish.mjs /tmp/topics.json "이름1,이름2"        (--check를 붙이면 검사만 한다)
import { execFileSync } from 'node:child_process'
import { createCipheriv, createHash, createHmac, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url)), at = name => resolve(here, name)
const [input, wanted, only] = process.argv.slice(2)
const fail = lines => { console.error(['올리지 않았습니다. 고쳐서 다시 실행하세요.', ...lines.map(l => '- ' + l)].join('\n')); process.exit(1) }
if (!input || !wanted) fail(['소식 파일의 경로와 관심사 이름을 함께 적어야 합니다'])
if (resolve(input).startsWith(here + sep)) fail(['잠그지 않은 소식 파일이 저장소 안에 있습니다. /tmp에 두세요'])

// 오늘 날짜는 한국 시간으로 여기서 정한다. FEED_NOW는 시험할 때만 쓴다: 앞날짜 파일이 올라가면 폰이 그날까지 새 소식을 받지 않는다
if (process.env.FEED_NOW && !only) fail(['FEED_NOW를 준 채로는 올릴 수 없습니다'])
const now = new Date(process.env.FEED_NOW ?? Date.now()), korea = o => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', ...o }).format(now)
const on = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(now)
const day = korea({ weekday: 'long' }) + ' 아침', date = korea({ month: 'long', day: 'numeric' })

let topics, home
try { ({ topics, home } = JSON.parse(readFileSync(input, 'utf8'))) } catch (e) { fail(['JSON으로 읽을 수 없습니다: ' + e.message]) }
if (!topics || !home) fail(['맨 바깥에 topics와 home이 있어야 합니다'])

const wrong = [], text = (where, v, min, max) => {
  if (typeof v !== 'string') return wrong.push(`${where}: 글이 없습니다`)
  if (v.trim().length < min || v.length > max) wrong.push(`${where}: ${min}~${max}자여야 하는데 ${v.length}자입니다`)
  if (/[<>]|\*\*|\]\(|https?:\/\//.test(v)) wrong.push(`${where}: 꾸밈 기호나 주소가 섞여 있습니다`)
}
const seenFile = at('seen.json'), seen = existsSync(seenFile) ? JSON.parse(readFileSync(seenFile, 'utf8')) : []
// 보낸 기사의 표시. 비밀값 없이 만들면 누구나 주소를 넣어 어떤 기사인지 맞춰 볼 수 있다. 비밀값은 이 저장소에 적지 않는다
const secret = process.env.SEEN_KEY ?? ''
if (createHash('sha256').update(secret).digest('hex').slice(0, 8) !== 'f7d29c58') fail(['SEEN_KEY가 없거나 다릅니다. 지시문에 적힌 명령을 그대로 쓰세요'])
const mark = u => createHmac('sha256', secret).update(u.hostname.replace(/^www\./, '') + u.pathname.replace(/\/$/, '')).digest('hex').slice(0, 24)
const names = wanted.split(',').map(s => s.trim()).filter(Boolean), marks = new Set()

const day2 = /^\d{1,2}월\s\d{1,2}일$/
const source = (where, row) => {
  const [who, link, when] = Array.isArray(row) ? row : []
  if (!who || !day2.test(when ?? '')) wrong.push(`${where}: [이름, 주소, "12월 31일"] 모양이어야 합니다`)
  let url; try { url = new URL(link) } catch {}
  if (url?.protocol === 'https:') return url
  wrong.push(`${where}: https 주소가 아닙니다`)
}
// 소식 하나를 검사한다. again은 다시 보내도 되는지, taken은 다른 칸에 이미 쓴 기사의 표시다
const story = (where, item, again, taken) => {
  text(`${where} 제목(t)`, item.t, 6, 60); text(`${where} 내용(b)`, item.b, 60, 600); text(`${where} 왜 중요한지(w)`, item.w, 10, 200); text(`${where} 출처 줄(m)`, item.m, 4, 80)
  if (typeof item.k !== 'string' || !String(item.t).includes(item.k)) wrong.push(`${where} 강조(k): 제목에 그대로 있는 말이거나 빈 글이어야 합니다`)
  if (typeof item.o !== 'boolean') wrong.push(`${where} 지난 소식(o): true나 false여야 합니다`)
  if (!Array.isArray(item.s) || item.s.length < 1 || item.s.length > 4) return wrong.push(`${where} 출처(s): 1~4개여야 합니다`)
  const [url] = item.s.map((row, n) => source(`${where} 출처 ${n + 1}`, row))
  if (!url) return
  const m = mark(url)
  if (!again && seen.some(s => s.m === m && s.on !== on)) wrong.push(`${where}: 이미 보낸 소식입니다 (${item.t}). 빼거나 달라진 점을 다룬 새 기사로 바꾸세요`)
  if (taken?.has(m)) wrong.push(`${where}: 관심사 칸에 이미 쓴 소식입니다 (${item.t}). 다른 소식으로 바꾸세요`)
  marks.add(m)
}

for (const extra of Object.keys(topics).filter(n => !names.includes(n))) wrong.push(`'${extra}'은 정한 관심사가 아닙니다`)
for (const name of names) {
  const topic = topics[name]
  if (!topic) { wrong.push(`'${name}'이 없습니다`); continue }
  if (topic.quiet != null) {
    if (!Array.isArray(topic.quiet) || topic.quiet.length !== 2) wrong.push(`${name} quiet: [제목, 설명] 두 개여야 합니다`)
    else { text(`${name} quiet 제목`, topic.quiet[0], 2, 40); text(`${name} quiet 설명`, topic.quiet[1], 5, 160) }
  }
  if (topic.note != null) text(`${name} note`, topic.note, 0, 160)
  const items = topic.items
  if (!Array.isArray(items) || items.length > 3 || (items.length === 0 && !topic.quiet)) { wrong.push(`${name}: 소식은 1~3개여야 합니다`); continue }
  items.forEach((item, i) => story(`${name} ${i + 1}번`, item, topic.quiet))
}
// 홈: 주요 뉴스와 숫자. 모자라도 관심사 소식은 올라가야 하므로 수가 적은 것은 알리기만 한다
const { news: heads, market } = home, taken = new Set(marks)
if (!Array.isArray(heads) || heads.length > 5) wrong.push('home의 news는 5개까지의 목록이어야 합니다')
else heads.forEach((item, i) => story(`홈 뉴스 ${i + 1}번`, item, false, taken))
if (!Array.isArray(market) || market.length > 6 || new Set(market.map(p => p?.n)).size !== market.length) wrong.push('home의 market은 이름이 겹치지 않는 6개까지의 목록이어야 합니다')
else market.forEach((p, i) => {
  const where = `홈 숫자 ${i + 1}번`
  text(`${where} 이름(n)`, p?.n, 2, 12)
  if (typeof p?.v !== 'string' || !/^\d{1,3}(,\d{3})*\.\d{2}$/.test(p.v)) wrong.push(`${where} 값(v): "4,214.17"처럼 따옴표 안에 적어야 합니다`)
  if (!/^([+-]\d{1,2}\.\d{2}|0\.00)%$/.test(p?.c ?? '')) wrong.push(`${where} 오르내림(c): "+0.31%", "-0.15%", "0.00%" 모양이어야 합니다`)
  if (!day2.test(p?.d ?? '')) wrong.push(`${where} 날짜(d): "12월 30일" 모양이어야 합니다`)
  source(`${where} 출처(s)`, p?.s)
})
if (wrong.length) fail(wrong)
console.log(`검사 통과: ${date} ${day}, ` + names.map(n => `${n} ${topics[n].items.length}개`).join(', ') + `, 홈 뉴스 ${heads.length}개, 숫자 ${market.length}개`)
if (heads.length < 3) console.log('주의: 홈 뉴스가 3개보다 적습니다. 더 찾을 수 있으면 채우세요')
if (only === '--check') process.exit(0)

// 잠그기: 폰의 짝(lock.txt)으로만 잠글 수 있고, 푸는 열쇠는 폰에만 있다
const info = Buffer.from('briefing-feed-1'), lock = Buffer.from(readFileSync(at('lock.txt'), 'utf8').trim(), 'base64')
if (lock.length !== 32) fail(['lock.txt가 잘못됐습니다'])
const theirs = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), lock]), type: 'spki', format: 'der' })
const once = generateKeyPairSync('x25519'), mine = once.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32)
const key = Buffer.from(hkdfSync('sha256', diffieHellman({ privateKey: once.privateKey, publicKey: theirs }), Buffer.concat([mine, lock]), info, 32))
const nonce = randomBytes(12), c = createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 }); c.setAAD(info)
const news = JSON.stringify({ on, day, date, topics, home: { news: heads, market } }).replace(/(\d월) (\d{1,2}일)/g, '$1\u00a0$2')   // 날짜 가운데에서 줄이 바뀌지 않게 한다
writeFileSync(at('today.bin'), Buffer.concat([mine, nonce, c.update(news), c.final(), c.getAuthTag()]))
const old = new Date(now - 14 * 864e5).toISOString().slice(0, 10)
writeFileSync(seenFile, JSON.stringify([...seen.filter(s => s.on > old && s.on !== on), ...[...marks].map(m => ({ on, m }))]) + '\n')
if (only === '--local') { console.log('잠갔습니다'); process.exit(0) }

const git = (...a) => execFileSync('git', ['-C', here, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const save = () => { git('add', 'today.bin', 'seen.json'); git('commit', '-qm', on) }
save()
for (let n = 1; ; n++) {
  try { git('push', '-q', 'origin', 'HEAD:main'); break } catch (e) {
    if (n === 4) fail(['GitHub에 올리지 못했습니다: ' + String(e.stderr).trim().split('\n').pop()])
    execFileSync('sleep', [String(2 ** n)])
    // 그사이 다른 것이 올라왔으면 그 위에 이 두 파일만 다시 얹는다
    try { git('fetch', '-q', 'origin', 'main'); git('reset', '-q', 'FETCH_HEAD'); save() } catch {}
  }
}
console.log('올렸습니다')

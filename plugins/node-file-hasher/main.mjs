import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

async function readStdin() {
  const chunks = []
  for await (const chunk of process.stdin) {
    chunks.push(chunk)
  }
  const raw = Buffer.concat(chunks).toString('utf-8').trim()
  return raw ? JSON.parse(raw) : {}
}

async function main() {
  const input = await readStdin()
  const filePath = String(input.filePath || '').trim()
  const expected = String(input.expected || '').trim().toLowerCase()

  if (!filePath) {
    console.error('请先选择一个本地文件')
    process.exit(1)
  }

  if (!fs.existsSync(filePath)) {
    console.error(`文件不存在: ${filePath}`)
    process.exit(1)
  }

  const stat = fs.statSync(filePath)
  console.log(`开始流式计算哈希: ${path.basename(filePath)} (${stat.size} bytes)`)

  const algos = ['md5', 'sha1', 'sha256', 'sha512']
  const hashers = Object.fromEntries(algos.map((a) => [a, crypto.createHash(a)]))

  await new Promise((resolve, reject) => {
    const stream = fs.createReadStream(filePath)
    stream.on('data', (chunk) => {
      for (const h of Object.values(hashers)) {
        h.update(chunk)
      }
    })
    stream.on('error', reject)
    stream.on('end', resolve)
  })

  const digests = Object.fromEntries(
    Object.entries(hashers).map(([k, h]) => [k.toUpperCase(), h.digest('hex')])
  )

  let verifyStatus = '未提供期望值'
  if (expected) {
    const matchedAlgo = Object.entries(digests).find(([, v]) => v.toLowerCase() === expected)
    verifyStatus = matchedAlgo ? `匹配成功 (${matchedAlgo[0]})` : '校验不匹配'
  }

  const result = {
    文件名: path.basename(filePath),
    文件大小: `${stat.size} bytes`,
    比对结果: verifyStatus,
    digests
  }

  console.log('哈希计算完成。')
  console.log('__TOOLBOX_RESULT__:' + JSON.stringify(result))
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
})

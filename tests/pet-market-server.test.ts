import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

function buildValidGlbBuffer(jsonChunkObj: Record<string, unknown> = { asset: { version: '2.0' } }): Buffer {
  const rawJson = Buffer.from(JSON.stringify(jsonChunkObj), 'utf8')
  const padLen = (4 - (rawJson.length % 4)) % 4
  const jsonPadded = Buffer.concat([rawJson, Buffer.alloc(padLen, 0x20)])
  const totalLength = 12 + 8 + jsonPadded.length
  const out = Buffer.alloc(totalLength)
  out.writeUInt32LE(0x46546c67, 0) // 'glTF'
  out.writeUInt32LE(2, 4) // version 2
  out.writeUInt32LE(totalLength, 8)
  out.writeUInt32LE(jsonPadded.length, 12)
  out.writeUInt32LE(0x4e4f534a, 16) // 'JSON'
  jsonPadded.copy(out, 20)
  return out
}

async function getFreePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(() => resolve(port))
    })
    srv.on('error', reject)
  })
}

async function waitForServer(baseUrl: string, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${baseUrl}/api/market/pets`)
      if (r.ok) return
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 120))
  }
  throw new Error('Timed out waiting for test update-server')
}

test('Pet Marketplace server API supports publish, thumbnail, list, download, permissions, and delete', async () => {
  const port = await getFreePort()
  const tmpDataDir = mkdtempSync(path.join(os.tmpdir(), 'tb-pet-market-test-'))
  const baseUrl = `http://127.0.0.1:${port}`

  const child = spawn(
    process.execPath,
    ['scripts/update-server.mjs', '--host', '127.0.0.1', '--port', String(port), '--data', tmpDataDir],
    { stdio: 'ignore' }
  )

  try {
    await waitForServer(baseUrl)

    // 1. Register user A (alice) & user B (bob)
    const regA = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: 'password123', displayName: 'Alice' })
    }).then((r) => r.json() as Promise<{ token: string; user: { id: string } }>)
    assert.ok(regA.token)

    const regB = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'bob', password: 'password123', displayName: 'Bob' })
    }).then((r) => r.json() as Promise<{ token: string; user: { id: string } }>)
    assert.ok(regB.token)

    // 2. Reject invalid non-GLB binary
    const badRes = await fetch(`${baseUrl}/api/market/pets/publish?name=BadModel`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${regA.token}`, 'Content-Type': 'application/octet-stream' },
      body: Buffer.from('not-a-glb-file')
    })
    assert.equal(badRes.status, 400)

    // 3. Publish valid GLB as Alice
    const glbBuf = buildValidGlbBuffer({ asset: { version: '2.0', generator: 'tb-test' } })
    const expectedSha = crypto.createHash('sha256').update(glbBuf).digest('hex')
    const pubRes = await fetch(
      `${baseUrl}/api/market/pets/publish?name=${encodeURIComponent('赛博橘猫')}&description=${encodeURIComponent('会翻跟头的 3D 橘猫')}&tags=${encodeURIComponent('萌宠,动物')}&yawOffsetDeg=180`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${regA.token}`,
          'Content-Type': 'application/octet-stream'
        },
        body: new Uint8Array(glbBuf)
      }
    )
    assert.equal(pubRes.status, 200)
    const pubData = (await pubRes.json()) as {
      ok: boolean
      pet: { id: string; name: string; sha256: string; yawOffsetDeg: number; tags: string[] }
    }
    assert.equal(pubData.ok, true)
    assert.equal(pubData.pet.name, '赛博橘猫')
    assert.equal(pubData.pet.sha256, expectedSha)
    assert.equal(pubData.pet.yawOffsetDeg, 180)
    assert.deepEqual(pubData.pet.tags, ['萌宠', '动物'])

    // 4. Upload PNG thumbnail
    const tinyPngB64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg=='
    const thumbRes = await fetch(
      `${baseUrl}/api/market/pets/${encodeURIComponent(pubData.pet.id)}/thumbnail`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${regA.token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ dataUrl: `data:image/png;base64,${tinyPngB64}` })
      }
    )
    assert.equal(thumbRes.status, 200)
    const thumbData = (await thumbRes.json()) as { ok: boolean; thumbnailUrl: string }
    assert.equal(thumbData.ok, true)
    assert.ok(thumbData.thumbnailUrl.includes('/thumbnail'))

    const thumbGet = await fetch(`${baseUrl}${thumbData.thumbnailUrl}`)
    assert.equal(thumbGet.status, 200)
    assert.equal(thumbGet.headers.get('content-type'), 'image/png')

    // 5. List pets with tag & query filter
    const listData = (await fetch(
      `${baseUrl}/api/market/pets?tag=${encodeURIComponent('萌宠')}&q=${encodeURIComponent('橘猫')}`
    ).then((r) => r.json())) as { pets: Array<{ id: string; downloads: number; thumbnailUrl: string }> }
    assert.equal(listData.pets.length, 1)
    assert.equal(listData.pets[0].id, pubData.pet.id)
    assert.ok(listData.pets[0].thumbnailUrl)

    // 6. Download pet binary & verify SHA-256 + download counter increment
    const dlRes = await fetch(
      `${baseUrl}/api/market/pets/${encodeURIComponent(pubData.pet.id)}/download`
    )
    assert.equal(dlRes.status, 200)
    assert.equal(dlRes.headers.get('x-pet-sha256'), expectedSha)
    assert.equal(dlRes.headers.get('x-pet-yaw'), '180')
    const dlBytes = Buffer.from(await dlRes.arrayBuffer())
    assert.equal(crypto.createHash('sha256').update(dlBytes).digest('hex'), expectedSha)

    const afterDl = (await fetch(`${baseUrl}/api/market/pets`).then((r) => r.json())) as {
      pets: Array<{ downloads: number }>
    }
    assert.equal(afterDl.pets[0].downloads, 1)

    // 7. Bob cannot delete Alice's pet (403); Alice can delete (200)
    const bobDel = await fetch(`${baseUrl}/api/market/pets/${encodeURIComponent(pubData.pet.id)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${regB.token}` }
    })
    assert.equal(bobDel.status, 403)

    const aliceDel = await fetch(
      `${baseUrl}/api/market/pets/${encodeURIComponent(pubData.pet.id)}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${regA.token}` }
      }
    )
    assert.equal(aliceDel.status, 200)

    const emptyList = (await fetch(`${baseUrl}/api/market/pets`).then((r) => r.json())) as {
      pets: unknown[]
    }
    assert.equal(emptyList.pets.length, 0)
  } finally {
    child.kill()
    await new Promise((r) => setTimeout(r, 150))
    rmSync(tmpDataDir, { recursive: true, force: true })
  }
})

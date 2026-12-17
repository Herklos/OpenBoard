import assert from "node:assert/strict"
import { test } from "node:test"
import { BoardError } from "../../src/store.ts"
import { sniff } from "../../src/attachments/sniff.ts"

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00])
const gif = Buffer.from("GIF89aXXXX", "ascii")
const webp = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP"), Buffer.from("ok")])
const pdf = Buffer.from("%PDF-1.7\n")

test("sniff reads magic bytes and refuses an empty file", () => {
  assert.equal(sniff(png), "image/png")
  assert.equal(sniff(jpeg), "image/jpeg")
  assert.equal(sniff(gif), "image/gif")
  assert.equal(sniff(Buffer.from("GIF87a")), "image/gif")
  assert.equal(sniff(webp), "image/webp")
  assert.equal(sniff(pdf), "application/pdf")
  assert.equal(sniff(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>")), "text/plain")
  assert.equal(sniff(Buffer.from("<html><script>no</script></html>")), "text/plain")
  assert.equal(sniff(Buffer.from([0x00, 0x01, 0xff, 0xfe])), "application/octet-stream")
  assert.throws(() => sniff(Buffer.alloc(0)), (error: unknown) => error instanceof BoardError)
})

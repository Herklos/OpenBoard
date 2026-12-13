import assert from "node:assert/strict"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { modelProblem, parseModels, projectDefinesProviders } from "../src/models.ts"
import { tmp } from "./helpers.ts"

test("parseModels reads one provider/model per line and ignores anything else", () => {
  assert.deepEqual([...parseModels("xai/grok-4.5\nmistral/zai-glm-5-4\n\nclaude-agent/opus[1m]\n")!], ["xai/grok-4.5", "mistral/zai-glm-5-4", "claude-agent/opus[1m]"])
  assert.equal(parseModels("Error: no server\n"), undefined)
})

test("modelProblem names a model the catalog lacks, and stays silent when it cannot know", () => {
  const offered = new Set(["xai/grok-4.5"])
  assert.equal(modelProblem("xai/grok-4.5", offered), undefined)
  assert.equal(modelProblem("xai/grok-0-missing", offered), "xai/grok-0-missing is not offered by opencode")
  assert.equal(modelProblem("xai/grok-0-missing", undefined), undefined)
  assert.equal(modelProblem(undefined, offered), undefined)
})

test("a project that defines its own providers is never judged against the catalog", () => {
  const dir = tmp()
  assert.equal(projectDefinesProviders(dir), false)
  writeFileSync(join(dir, "opencode.json"), '{ "model": "x/y" }')
  assert.equal(projectDefinesProviders(dir), false)
  writeFileSync(join(dir, "opencode.json"), '{ "provider": { "local": {} } }')
  assert.equal(projectDefinesProviders(dir), true)
  rmSync(join(dir, "opencode.json"))
  mkdirSync(join(dir, ".opencode"))
  writeFileSync(join(dir, ".opencode", "opencode.jsonc"), '// c\n{ "provider": {} }')
  assert.equal(projectDefinesProviders(dir), true)
  writeFileSync(join(dir, ".opencode", "opencode.jsonc"), '// { "provider": {} }\n{ "model": "x/y" }\n')
  assert.equal(projectDefinesProviders(dir), false)
  writeFileSync(join(dir, ".opencode", "opencode.jsonc"), '{ /* "provider": {} */ "model": "x/y" }\n')
  assert.equal(projectDefinesProviders(dir), false)
  writeFileSync(join(dir, ".opencode", "opencode.jsonc"), '{ "url": "https://example.test/provider" }\n')
  assert.equal(projectDefinesProviders(dir), false)
})

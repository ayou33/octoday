/**
 * Upload gate for prepared smoke artifacts. Revalidates the artifact
 * directory in a separate process before actions/upload-artifact may run:
 * it requires an absolute, unique, link-free artifact directory under the OS
 * temporary directory or RUNNER_TEMP, an explicit readiness marker
 * (.smoke-artifact-ready.json), the exact allowlisted file set, and matching
 * content hashes. The gate is fail-closed: upload_ready=true and upload_path
 * are written to --github-output only when every check passes.
 *
 * Exit codes:
 *   0  artifact validated; upload may proceed
 *   1  artifact rejected or output could not be written; upload must not run
 *   2  usage error
 */
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import {
  SmokeArtifactError,
  appendGithubKeyValues,
  validatePreparedSmokeArtifact,
  type ArtifactValidationResult,
} from './prepare-smoke-artifact.ts'

export interface GateArgs {
  artifact: string
  githubOutput: string | null
  help: boolean
}

export const SMOKE_ARTIFACT_UPLOAD_GATE_USAGE = `Usage: node scripts/smoke-artifact-upload-gate.ts --artifact <artifactDir> [--github-output <file>]

Revalidates a prepared smoke artifact directory (readiness marker, exact
allowlisted file set, no links or junctions, content hashes, size limits) and
appends upload_ready=true plus upload_path only when the artifact is safe to
upload. Otherwise appends upload_ready=false and exits nonzero.
`

const GATE_OUTPUT_KEYS = ['upload_ready', 'upload_path', 'upload_reason']

function gateUsage(message: string): SmokeArtifactError {
  return new SmokeArtifactError(message, 'usage', 2)
}

export function parseGateArgs(argv: string[]): GateArgs {
  let parsed
  try {
    parsed = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        artifact: { type: 'string' },
        'github-output': { type: 'string' },
        help: { type: 'boolean', default: false },
      },
    })
  } catch (error) {
    throw gateUsage(`invalid arguments: ${error instanceof Error ? error.message : String(error)}`)
  }
  const values = parsed.values
  if (values.help === true) return { artifact: '', githubOutput: null, help: true }
  if (values.artifact === undefined) throw gateUsage('missing required option --artifact')
  const artifact = values.artifact as string
  const githubOutputRaw = values['github-output']
  if (githubOutputRaw !== undefined && (typeof githubOutputRaw !== 'string' || githubOutputRaw.trim().length === 0)) {
    throw gateUsage('--github-output requires a non-empty file path')
  }
  return {
    artifact,
    githubOutput: typeof githubOutputRaw === 'string' ? githubOutputRaw : null,
    help: false,
  }
}

function findGithubOutputArg(argv: string[]): string | null {
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '--github-output') {
      const value = argv[index + 1]
      return typeof value === 'string' && value.trim().length > 0 ? value : null
    }
    if (arg.startsWith('--github-output=')) {
      const value = arg.slice('--github-output='.length)
      return value.trim().length > 0 ? value : null
    }
  }
  return null
}

function writeGateOutput(githubOutput: string | null, ready: boolean, artifactPath: string | null, reason: string): boolean {
  if (githubOutput === null) return true
  const entries: Array<[string, string]> = ready && artifactPath !== null
    ? [['upload_ready', 'true'], ['upload_path', artifactPath]]
    : [['upload_ready', 'false'], ['upload_reason', reason]]
  try {
    appendGithubKeyValues(githubOutput, entries, GATE_OUTPUT_KEYS, process.cwd())
    return true
  } catch (error) {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`)
    return false
  }
}

export function runGateCli(argv: string[]): number {
  let outputPath: string | null = null
  try {
    let args: GateArgs
    try {
      args = parseGateArgs(argv)
    } catch (error) {
      const reason = error instanceof SmokeArtifactError ? 'usage' : 'internal_error'
      writeGateOutput(findGithubOutputArg(argv), false, null, reason)
      console.error(`error: ${error instanceof Error ? error.message : String(error)}`)
      if (error instanceof SmokeArtifactError && error.code === 'usage') console.error(SMOKE_ARTIFACT_UPLOAD_GATE_USAGE)
      return 2
    }
    if (args.help) {
      console.log(SMOKE_ARTIFACT_UPLOAD_GATE_USAGE)
      return 0
    }
    outputPath = args.githubOutput
    let result: ArtifactValidationResult
    try {
      result = validatePreparedSmokeArtifact(args.artifact, process.cwd())
    } catch {
      result = {
        ok: false,
        reason: 'internal_error',
        detail: 'artifact validation failed unexpectedly',
        artifactPath: null,
        marker: null,
      }
    }
    if (result.ok && result.artifactPath !== null) {
      const written = writeGateOutput(outputPath, true, result.artifactPath, 'ok')
      if (!written) return 1
      console.log('upload_ready: true')
      console.log(`upload_path: ${result.artifactPath}`)
      return 0
    }
    writeGateOutput(outputPath, false, null, result.reason)
    console.log('upload_ready: false')
    console.log(`upload_reason: ${result.reason}`)
    if (result.ok) console.error('error: artifact path was unavailable after validation')
    return 1
  } catch (error) {
    writeGateOutput(outputPath, false, null, 'internal_error')
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
}

function isMainModule(): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    const left = realpathSync.native(resolve(entry))
    const right = realpathSync.native(fileURLToPath(import.meta.url))
    return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
  } catch {
    return resolve(entry) === resolve(fileURLToPath(import.meta.url))
  }
}

if (isMainModule()) {
  process.exitCode = runGateCli(process.argv.slice(2))
}

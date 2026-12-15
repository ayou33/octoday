#!/usr/bin/env node

import { spawnSync } from 'node:child_process'

const [command] = process.argv.splice(2, 1)

function runBuild() {
  const npmExecPath = process.env.npm_execpath
  const scriptArgs = ['run', 'build']
  const result = npmExecPath
    ? /\.(?:[cm]?js)$/i.test(npmExecPath)
      ? spawnSync(process.execPath, [npmExecPath, ...scriptArgs], { stdio: 'inherit' })
      : spawnSync(npmExecPath, scriptArgs, { stdio: 'inherit' })
    : spawnSync('npm', scriptArgs, { stdio: 'inherit', shell: true })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

switch (command) {
  case undefined:
    runBuild()
    await import('../server/index.ts')
    break
  case '-h':
  case '--help':
    console.log('OctoDay\n\nUsage: octoday [<dev | start | storage:compact>]\n\nRunning without a command builds and then starts OctoDay.')
    break
  case 'dev':
    await import('./dev.ts')
    break
  case 'start':
    await import('../server/index.ts')
    break
  case 'storage:compact':
    await import('./compact-storage.ts')
    break
  default:
    console.error(`Unknown OctoDay command: ${command}. Run octoday --help for available commands.`)
    process.exitCode = 1
}

import { issueDevLicense } from '../src/lib/pro-core.js'

const secret = process.env.LEFTOFF_LICENSE_SECRET
if (!secret) {
  process.stderr.write('Set LEFTOFF_LICENSE_SECRET to the same value the sync function uses.\n')
  process.exit(1)
}

process.stdout.write(`${issueDevLicense(secret)}\n`)

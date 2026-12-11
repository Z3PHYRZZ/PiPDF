import { useState } from 'react'
import { Lock } from 'lucide-react'
import { Dropzone, FileChips, Button, ErrorNote, Field, inputCls } from '../components/ui'
import { ToolLayout, useToolRun, ResultCard } from '../components/ToolShell'
import { encryptPdf } from '../lib/qpdf'
import { readBytes } from '../lib/pdf'

export default function ProtectTool() {
  const [file, setFile] = useState<File | null>(null)
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const { running, error, result, run, reset } = useToolRun()

  const doRun = () =>
    run(async () => {
      if (!file) throw new Error('Choose a PDF first.')
      if (password.length < 4) throw new Error('Use a password of at least 4 characters.')
      if (password !== confirm) throw new Error('Passwords do not match.')
      const bytes = new Uint8Array(await readBytes(file))
      const out = await encryptPdf(bytes, password, password)
      return {
        filename: 'protected.pdf',
        bytes: out,
        note: 'AES-256 encrypted. You will need this password to open the file.',
      }
    })

  return (
    <ToolLayout title="Protect PDF" description="Encrypt with a password using AES-256 (via qpdf WASM).">
      {result ? (
        <ResultCard result={result} onReset={reset} />
      ) : (
        <div className="space-y-5">
          {!file ? (
            <Dropzone accept="application/pdf" multiple={false} onFiles={(f) => setFile(f[0])} />
          ) : (
            <>
              <FileChips files={[file]} onClear={() => setFile(null)} />
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Password">
                  <input
                    type="password"
                    className={inputCls}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </Field>
                <Field label="Confirm password">
                  <input
                    type="password"
                    className={inputCls}
                    value={confirm}
                    onChange={(e) => setConfirm(e.target.value)}
                  />
                </Field>
              </div>
              <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-300">
                There is no recovery. If you lose the password, the file stays locked.
              </p>
              {error && <ErrorNote message={error} />}
              <Button onClick={doRun} loading={running}>
                <Lock className="h-4 w-4" /> Encrypt PDF
              </Button>
            </>
          )}
        </div>
      )}
    </ToolLayout>
  )
}

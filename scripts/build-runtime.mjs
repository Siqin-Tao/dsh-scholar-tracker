import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const lib = join(root, 'lib')
const builtins = new Set(builtinModules)
const runtimeFiles = []

function collect(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) collect(path)
    else if (entry.isFile() && entry.name.endsWith('.js') && path !== join(lib, 'client.js')) runtimeFiles.push(path)
  }
}

collect(lib)
runtimeFiles.sort()
const outputs = []
const bundledPackages = new Map()

for (const entryPoint of runtimeFiles) {
  const result = await build({
    absWorkingDir: root,
    entryPoints: [entryPoint],
    outfile: entryPoint,
    write: false,
    metafile: true,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    minifyWhitespace: true,
    minifySyntax: true,
    minifyIdentifiers: false,
    legalComments: 'inline',
    banner: { js: "import { createRequire as __dshEmailCreateRequire } from 'node:module'; const require = __dshEmailCreateRequire(import.meta.url);" },
    plugins: [{
      name: 'dsh-email-preserve-relative-runtime-modules',
      setup(builder) {
        builder.onResolve({ filter: /^\.{1,2}[\\/]/ }, args => {
          // Preserve compiled module depth, deep imports, import.meta assets and the self-Worker.
          if (args.importer && resolve(args.importer) === entryPoint) return { path: args.path, external: true }
          return null
        })
      },
    }],
  })

  const output = result.outputFiles[0]
  if (!output) throw new Error('Missing runtime output for ' + relative(root, entryPoint))
  outputs.push({ entryPoint, text: output.text })

  for (const metadata of Object.values(result.metafile.outputs)) {
    for (const item of metadata.imports) {
      if (!item.external || item.path.startsWith('node:') || item.path.startsWith('.') || builtins.has(item.path)) continue
      throw new Error('Unbundled production dependency ' + item.path + ' in ' + relative(root, entryPoint))
    }
    for (const [input, usage] of Object.entries(metadata.inputs)) {
      if (!usage.bytesInOutput) continue
      const segments = input.split(/[\\/]/)
      const index = segments.lastIndexOf('node_modules')
      if (index < 0) continue
      const packageDepth = segments[index + 1]?.startsWith('@') ? 2 : 1
      const packageDirectory = resolve(root, segments.slice(0, index + 1 + packageDepth).join(sep))
      bundledPackages.set(packageDirectory, true)
    }
  }
}

for (const output of outputs) writeFileSync(output.entryPoint, output.text)

const MIT_LICENSE = `The MIT License (MIT)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`

const notices = new Map()
for (const directory of bundledPackages.keys()) {
  const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
  const files = readdirSync(directory)
  const license = files.find(name => /^(?:licen[cs]e|notice)(?:$|[.-])/i.test(name))
  if (!license && manifest.license !== 'MIT') throw new Error('License file missing for bundled dependency ' + manifest.name + '@' + manifest.version)
  const id = manifest.name + '@' + manifest.version
  const licenseText = license
    ? readFileSync(join(directory, license), 'utf8').replace(/\r\n/g, '\n').trim()
    : 'The upstream npm package declares MIT in package.json but ships no standalone license file.\n'
      + 'Copyright (c) ' + id + ' contributors\n\n' + MIT_LICENSE
  notices.set(id, id + '\nLicense: ' + String(manifest.license ?? 'See license text') + '\n\n' + licenseText)
}

const PDFJS_NOTICE = 'Mozilla pdf.js (embedded inside unpdf)\nLicense: Apache-2.0\n\n'
  + 'The PDF text extractor bundles Mozilla pdf.js, Copyright 2012 Mozilla Foundation.\n'
  + 'Apache License, Version 2.0: https://github.com/mozilla/pdf.js/blob/master/LICENSE\n'
  + 'pdf.js is used only for local text extraction; no PDF is uploaded by this package.'
const noticeText = '# Scholar literature tracker third-party notices\n\n'
  + 'This distribution embeds the following production dependencies in lib/.\n'
  + 'Development-only tools and the public upstream updater are not included.\n\n'
  + [...notices.values()].sort().join('\n\n---\n\n') + '\n\n---\n\n' + PDFJS_NOTICE + '\n'
writeFileSync(join(root, 'THIRD_PARTY_NOTICES.txt'), noticeText)
console.log('Self-contained runtime: ' + runtimeFiles.length + ' modules, ' + notices.size + ' embedded packages; external production dependencies: 0')

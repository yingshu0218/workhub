import { build } from 'esbuild'
import { join } from 'node:path'
const out = process.argv[2] || 'dist-server'
await build({entryPoints:['scripts/integration/repositories.ts'],bundle:true,platform:'node',format:'esm',target:'node20',tsconfig:'tsconfig.app.json',outfile:join(out, 'repository-harness.mjs'),plugins:[{name:'no-browser',setup(b){b.onResolve({filter:/browser$/},a=>a.kind==='dynamic-import'&&a.importer.includes('storage')?{path:a.path,external:true}:undefined)}}]})

await build({entryPoints:['scripts/integration/client-runtime.ts'],bundle:true,platform:'node',format:'esm',target:'node22',tsconfig:'tsconfig.app.json',outfile:join(out, 'client-runtime.mjs'),define:{'import.meta.env.PROD':'true','import.meta.env.DEV':'false'}})

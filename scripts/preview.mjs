// Disposable in-memory studio. This script is never bundled into the Worker.
import { createServer } from 'node:http';
import { localDb } from '../tests/local-db.mjs';
import worker from '../dist/server/index.js';
const env={DB:localDb(),STUDIO_OWNER_EMAIL:'demo@example.test'};
const arg = name => process.argv.includes(name) ? process.argv[process.argv.indexOf(name)+1] : undefined;
const port=Number(arg('--port') || process.env.PORT || 5173);
createServer(async (req,res)=>{
  try {
    const parts=[];
    for await (const chunk of req) parts.push(chunk);
    const request=new Request(new URL(req.url,'http://localhost'),{method:req.method,
      headers:{...req.headers,'oai-authenticated-user-id':'preview','oai-authenticated-user-email':env.STUDIO_OWNER_EMAIL},
      body:parts.length ? Buffer.concat(parts) : undefined});
    const result=await worker.fetch(request,env);
    res.writeHead(result.status,Object.fromEntries(result.headers));
    res.end(Buffer.from(await result.arrayBuffer()));
  } catch {res.writeHead(500);res.end();}
}).listen(port,arg('--host') || '127.0.0.1',()=>console.log('Local preview on port '+port));

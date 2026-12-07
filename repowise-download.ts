import { lookup } from 'node:dns/promises';
import { get } from 'node:https';
import { Readable } from 'node:stream';

function networkCode(error:unknown):string|undefined{
  if(!(error instanceof Error))return undefined;
  return (error as NodeJS.ErrnoException).code??(error.cause as NodeJS.ErrnoException|undefined)?.code;
}

function readFromAddress(url:URL,address:string,headers:Record<string,string>,signal:AbortSignal):Promise<Response>{
  return new Promise((resolve,reject)=>{
    // Only the TCP destination changes. Keep the PyPI hostname for HTTP, SNI and certificate validation.
    const request=get({hostname:address,servername:url.hostname,path:url.pathname,agent:false,
      headers:{...headers,Host:url.hostname},signal},incoming=>{
      request.setTimeout(0);
      if(incoming.statusCode!==200){
        incoming.destroy();
        reject(new Error(`PyPI: HTTP ${incoming.statusCode}`));
        return;
      }
      const responseHeaders=new Headers();
      if(incoming.headers['content-length'])responseHeaders.set('content-length',incoming.headers['content-length']);
      resolve(new Response(Readable.toWeb(incoming) as ReadableStream<Uint8Array>,{status:incoming.statusCode,headers:responseHeaders}));
    });
    request.setTimeout(10000,()=>request.destroy(Object.assign(new Error('PyPI: время ожидания истекло.'),{code:'ETIMEDOUT'})));
    request.on('error',reject);
  });
}

const retryable=new Set(['ECONNRESET','ECONNREFUSED','ETIMEDOUT','ENETUNREACH','EHOSTUNREACH','UND_ERR_CONNECT_TIMEOUT']);

/** Some CDN addresses accept TCP and reset the TLS handshake, after address selection has finished. */
export async function fetchPypi(url:string,headers:Record<string,string>,signal:AbortSignal):Promise<Response>{
  try{return await fetch(url,{headers,signal});}
  catch(cause){
    signal.throwIfAborted();
    if(!retryable.has(networkCode(cause)??'')||Object.keys(process.env).some(key=>/^(https?|all)_proxy$/i.test(key)&&process.env[key]))throw cause;
    const target=new URL(url);
    if(target.origin!=='https://pypi.org'&&target.origin!=='https://files.pythonhosted.org')throw cause;
    const addresses=await lookup(target.hostname,{all:true});
    let lastError=cause;
    for(const address of new Set(addresses.map(record=>record.address))){
      signal.throwIfAborted();
      try{return await readFromAddress(target,address,headers,signal);}
      catch(error){
        signal.throwIfAborted();
        if(!retryable.has(networkCode(error)??''))throw error;
        lastError=error;
      }
    }
    throw lastError;
  }
}

import { lookup } from 'node:dns/promises';
import { get } from 'node:https';
import { Readable } from 'node:stream';

function networkCode(error:unknown):string|undefined{
  if(!(error instanceof Error))return undefined;
  return (error as NodeJS.ErrnoException).code??(error.cause as NodeJS.ErrnoException|undefined)?.code;
}

const allowedOrigins=new Set(['https://pypi.org','https://files.pythonhosted.org']);

function readFromAddress(url:URL,address:string,headers:Record<string,string>,signal:AbortSignal,redirects=0):Promise<Response>{
  return new Promise((resolve,reject)=>{
    // Only the TCP destination changes. Keep the PyPI hostname for HTTP, SNI and certificate validation.
    const request=get({hostname:address,servername:url.hostname,path:url.pathname+url.search,agent:false,
      headers:{...headers,Host:url.hostname},signal},incoming=>{
      request.setTimeout(0);
      const status=incoming.statusCode??0;
      if(status>=300&&status<400&&incoming.headers.location&&redirects<3){
        incoming.destroy();
        try{
          const next=new URL(incoming.headers.location,url);
          if(!allowedOrigins.has(next.origin)){reject(new Error(`PyPI: недопустимый редирект ${next.origin}`));return;}
          void fetchPypi(next.toString(),headers,signal,redirects+1).then(resolve,reject);
        }catch(error){reject(error);}
        return;
      }
      if(status!==200){
        incoming.destroy();
        reject(new Error(`PyPI: HTTP ${status}`));
        return;
      }
      const responseHeaders=new Headers();
      if(incoming.headers['content-length'])responseHeaders.set('content-length',incoming.headers['content-length']);
      resolve(new Response(Readable.toWeb(incoming) as ReadableStream<Uint8Array>,{status,headers:responseHeaders}));
    });
    request.setTimeout(10000,()=>request.destroy(Object.assign(new Error('PyPI: время ожидания истекло.'),{code:'ETIMEDOUT'})));
    request.on('error',reject);
  });
}

const retryable=new Set(['ECONNRESET','ECONNREFUSED','ETIMEDOUT','ENETUNREACH','EHOSTUNREACH','UND_ERR_CONNECT_TIMEOUT']);

/** Some CDN addresses accept TCP and reset the TLS handshake, after address selection has finished. */
export async function fetchPypi(url:string,headers:Record<string,string>,signal:AbortSignal,redirects=0):Promise<Response>{
  try{return await fetch(url,{headers,signal});}
  catch(cause){
    signal.throwIfAborted();
    if(!retryable.has(networkCode(cause)??'')||Object.keys(process.env).some(key=>/^(https?|all)_proxy$/i.test(key)&&process.env[key]))throw cause;
    const target=new URL(url);
    if(!allowedOrigins.has(target.origin))throw cause;
    const addresses=await lookup(target.hostname,{all:true});
    let lastError=cause;
    for(const address of new Set(addresses.map(record=>record.address))){
      signal.throwIfAborted();
      try{return await readFromAddress(target,address,headers,signal,redirects);}
      catch(error){
        signal.throwIfAborted();
        if(!retryable.has(networkCode(error)??''))throw error;
        lastError=error;
      }
    }
    throw lastError;
  }
}

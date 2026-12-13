import { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { useI18n } from './ui';

export function PlanPdfViewer({url}:{url:string}) {
  const {t}=useI18n();
  const canvas=useRef<HTMLCanvasElement>(null);
  const [pdf,setPdf]=useState<PDFDocumentProxy>();
  const [page,setPage]=useState(1);
  const [failed,setFailed]=useState(false);
  const [rendered,setRendered]=useState(false);

  useEffect(()=>{
    const request=new AbortController();
    let destroy:(()=>Promise<void>)|undefined;
    setFailed(false);
    setPdf(undefined);
    setPage(1);
    setRendered(false);
    void (async()=>{
      const [library,worker,response]=await Promise.all([
        import('pdfjs-dist/legacy/build/pdf.mjs'),
        import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
        fetch(url,{credentials:'same-origin',cache:'no-store',signal:request.signal}),
      ]);
      if(!response.ok||response.headers.get('content-type')?.split(';')[0]!=='application/pdf')throw new Error('PLAN_PDF_UNAVAILABLE');
      const data=new Uint8Array(await response.arrayBuffer());
      if(request.signal.aborted)return;
      library.GlobalWorkerOptions.workerSrc=worker.default;
      const task=library.getDocument({data,isEvalSupported:false,useSystemFonts:true,stopAtErrors:true,
        maxImageSize:16_000_000,canvasMaxAreaInBytes:16_000_000,isOffscreenCanvasSupported:false});
      destroy=()=>task.destroy();
      const document=await task.promise;
      if(!request.signal.aborted)setPdf(document);
    })().catch(()=>{if(!request.signal.aborted)setFailed(true)});
    return ()=>{
      request.abort();
      void destroy?.().catch(()=>{});
    };
  },[url]);

  useEffect(()=>{
    if(!pdf||!canvas.current)return;
    const target=canvas.current;
    let cancelled=false;
    let cancelRender:(()=>void)|undefined;
    setRendered(false);
    void (async()=>{
      const sheet=await pdf.getPage(page);
      if(cancelled)return;
      const size=sheet.getViewport({scale:1});
      const viewport=sheet.getViewport({scale:Math.min(1700/size.width,2100/size.height)});
      target.width=Math.ceil(viewport.width);
      target.height=Math.ceil(viewport.height);
      const task=sheet.render({canvas:target,viewport});
      cancelRender=()=>task.cancel();
      await task.promise;
      if(!cancelled)setRendered(true);
    })().catch(()=>{if(!cancelled)setFailed(true)});
    return ()=>{cancelled=true;cancelRender?.()};
  },[pdf,page]);

  return <>
    {pdf&&pdf.numPages>1&&<nav className="plan-pdf-pages" aria-label={t('plansPdfPages')}>
      <button type="button" className="button" disabled={page<=1} onClick={()=>setPage(page-1)}>{t('plansPdfPrevious')}</button>
      <span aria-live="polite">{t('plansPdfPage',{page,total:pdf.numPages})}</span>
      <button type="button" className="button" disabled={page>=pdf.numPages} onClick={()=>setPage(page+1)}>{t('plansPdfNext')}</button>
    </nav>}
    {failed?<p className="notice" role="status">{t('plansPdfFailed')}</p>:!rendered?<p role="status">{t('plansPdfLoading')}</p>:null}
    <div className="plan-pdf-page" hidden={!rendered||failed}>
      <canvas key={page} ref={canvas} aria-label={t('plansOpen')}/>
    </div>
  </>;
}

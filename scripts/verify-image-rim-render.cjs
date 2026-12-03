const assert = require('node:assert/strict');
const fs = require('node:fs');
const puppeteer = require('puppeteer');
const { buildSync } = require('esbuild');

// Pixel oracle: a black source rim must not acquire white/bright dotted edges
// from the background RGB stored underneath the transparent product cutout.
(async () => {
  const label = process.argv[2] || 'after';
  const browser = await puppeteer.launch({ headless: true,
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1200, height: 800, deviceScaleFactor: 1 });
    await page.setContent('<body style="margin:0;background:#d7dbe0;font:16px Arial"></body>');
    await page.addScriptTag({ content: buildSync({ entryPoints: ['scripts/semantic-preview-entry.ts'],
      bundle: true, write: false, format: 'iife', globalName: 'Rim' }).outputFiles[0].text });
    const metrics = await page.evaluate(() => {
      const {THREE:T,buildParametricEyewear3D} = Rim;
      const source = document.createElement('canvas');source.width=600;source.height=280;
      const c=source.getContext('2d');c.fillStyle='#ffffff';c.fillRect(0,0,600,280);
      const centers=[{x:170,y:140},{x:430,y:140}];
      const contour=(center,rx,ry)=>Array.from({length:128},(_,i)=>({
        x:center.x+Math.cos(i*Math.PI/64)*rx,y:center.y+Math.sin(i*Math.PI/64)*ry}));
      for(const p of centers){c.beginPath();c.ellipse(p.x,p.y,112,90,0,0,Math.PI*2);
        c.fillStyle='#181818';c.fill();c.beginPath();c.ellipse(p.x,p.y,103,81,0,0,Math.PI*2);
        c.fillStyle='#485363';c.fill();}
      const pixels=c.getImageData(0,0,600,280);
      for(let i=0;i<pixels.data.length;i+=4)if(pixels.data[i]===255)pixels.data[i+3]=0;
      c.putImageData(pixels,0,0);document.body.append(source);
      const geometry={bridge:{x:300,y:140},opticalPupilY:140,frontWidth:600,lensSpan:260,
        surfaceMaskReliable:true,quality:'detected',templesEstimated:true,
        lenses:centers.map(center=>({center,outer:contour(center,112.7,90.7),
          inner:contour(center,103,81),color:[72,83,99],opacity:.79}))};
      const model=buildParametricEyewear3D({canvas:source,geometry});
      const scene=new T.Scene();scene.add(model);
      const camera=new T.OrthographicCamera(-5,5,2.4,-2.4,.1,100);camera.position.z=30;
      const canvas=document.createElement('canvas');document.body.append(canvas);
      const renderer=new T.WebGLRenderer({canvas,alpha:true,antialias:true});
      renderer.setSize(1000,480);renderer.outputColorSpace=T.SRGBColorSpace;
      scene.add(new T.HemisphereLight(0xffffff,0xffffff,1));
      const light=new T.DirectionalLight(0xffffff,1);light.position.set(0,0,30);scene.add(light);
      const result=[];
      for(const yaw of [0,.55]){
        model.rotation.y=yaw;
        // Inspect extrusion itself, outside the authored front/lens layers.
        model.traverse(o=>{if(o instanceof T.Mesh)o.visible=/image-rim/.test(o.name);});
        renderer.render(scene,camera);
        const out=document.createElement('canvas');out.width=1000;out.height=480;
        const oc=out.getContext('2d');oc.drawImage(canvas,0,0);document.body.append(out);
        const p=oc.getImageData(0,0,1000,480).data;let bright=0,visible=0;
        for(let i=0;i<p.length;i+=4)if(p[i+3]>200){visible++;if(Math.min(p[i],p[i+1],p[i+2])>160)bright++;}
        let maxWrapError=0;
        model.traverse(o=>{if(!/image-rim/.test(o.name))return;
          const positions=o.geometry.getAttribute('position'),index=o.geometry.index;
          const count=index?index.count:positions.count;
          for(let i=0;i<count;i+=3){
            const xs=[0,1,2].map(k=>positions.getX(index?index.getX(i+k):i+k));
            const mean=xs.reduce((a,b)=>a+b,0)/3;
            maxWrapError=Math.max(maxWrapError,xs.reduce((sum,x)=>sum+(x-mean)**2,0)/108);
          }
        });
        result.push({yaw,bright,visible,maxWrapError});
      }
      const lens=model.getObjectByName('image-lens-left');
      result.push({opaqueSourceLensOpacity:lens.material.opacity});
      // Existing translucent source alpha already expresses optical opacity.
      const translucent=source.getContext('2d').getImageData(0,0,600,280);
      for(let i=0;i<translucent.data.length;i+=4)if(translucent.data[i]===72)translucent.data[i+3]=102;
      source.getContext('2d').putImageData(translucent,0,0);
      geometry.lenses.forEach(l=>l.opacity=.4);
      const alphaModel=buildParametricEyewear3D({canvas:source,geometry});
      result.push({translucentSourceLensOpacity:alphaModel.getObjectByName('image-lens-left').material.opacity});
      return result;
    });
    fs.mkdirSync('scratch/rim-render',{recursive:true});
    fs.writeFileSync(`scratch/rim-render/${label}.json`,JSON.stringify(metrics,null,2));
    await page.screenshot({path:`scratch/rim-render/${label}.png`,fullPage:true});
    console.log(metrics);
    for(const row of metrics.filter(m=>m.yaw!==undefined)) {
      assert(row.visible>2000,'Rim remains continuous and visible');
      // Under the fixed frontal key a continuous, broad reflection is valid;
      // fragmented cap triangles formerly turn over one fifth of the rim white.
      assert(row.bright/row.visible<.08,`Black source acquired bright dotted edge: ${JSON.stringify(row)}`);
      assert(row.maxWrapError<.001,'Rim triangles must follow the curved surface instead of bridging it');
    }
    assert(Math.abs(metrics[2].opaqueSourceLensOpacity-.79)<.001,'Opaque source uses measured optical transmission');
    assert.equal(metrics[3].translucentSourceLensOpacity,1,'Original lens alpha must not be multiplied twice');
    console.log('PASS black source rim stays dark in front/turned views; measured optical opacity, native alpha preserved.');
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});

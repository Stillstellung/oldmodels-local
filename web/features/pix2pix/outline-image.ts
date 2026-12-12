/** Read raster dimensions before allocating decoded pixels. No SVG or animated WebP. */
export function outlineDimensions(bytes: ArrayBuffer, type: string): [number, number] {
  const v=new DataView(bytes), u=new Uint8Array(bytes);
  const text=(offset:number,length:number)=>String.fromCharCode(...u.subarray(offset,offset+length));
  let width=0,height=0;
  if(type==='image/png'&&v.byteLength>=24&&v.getUint32(0)===0x89504e47&&text(12,4)==='IHDR') {width=v.getUint32(16);height=v.getUint32(20);}
  else if(type==='image/jpeg'&&v.byteLength>=4&&v.getUint16(0)===0xffd8) {
    let i=2;
    while(i+4<=v.byteLength) {
      if(u[i++]!==255)break;while(u[i]===255)i++;const marker=u[i++];
      if(marker===0xda||marker===0xd9)break;
      if(marker===1||(marker>=0xd0&&marker<=0xd7))continue;
      if(i+2>v.byteLength)break;const length=v.getUint16(i);if(length<2||i+length>v.byteLength)break;
      if([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)&&length>=7){height=v.getUint16(i+3);width=v.getUint16(i+5);break;}i+=length;
    }
  } else if(type==='image/webp'&&v.byteLength>=30&&text(0,4)==='RIFF'&&text(8,4)==='WEBP') {
    const kind=text(12,4);
    if(kind==='VP8X'&&!(u[20]&2)){width=1+u[24]+(u[25]<<8)+(u[26]<<16);height=1+u[27]+(u[28]<<8)+(u[29]<<16);}
    else if(kind==='VP8 '&&u[23]===157&&u[24]===1&&u[25]===42){width=v.getUint16(26,true)&16383;height=v.getUint16(28,true)&16383;}
    else if(kind==='VP8L'&&u[20]===47){const bits=v.getUint32(21,true);width=(bits&16383)+1;height=((bits>>>14)&16383)+1;}
  }
  if(!width||!height||width*height>40_000_000)throw new Error('Choose a valid PNG, JPEG or WebP outline up to 40 megapixels.');
  return [width,height];
}

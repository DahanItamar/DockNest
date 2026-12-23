import {LOGO_BYTES,PICTURE_SIDE} from './limits.js';

const toBlob=(canvas,quality)=>new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',quality));
export async function shrinkPicture(file){
 const image=await createImageBitmap(file).catch(()=>{throw new Error('Choose a PNG, JPEG or WebP picture.')});
 let side=Math.min(PICTURE_SIDE,Math.max(image.width,image.height));
 try{
  while(side>=320){
   const scale=side/Math.max(image.width,image.height),canvas=document.createElement('canvas');
   canvas.width=Math.round(image.width*scale);canvas.height=Math.round(image.height*scale);
   canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
   for(const quality of [0.82,0.68,0.54]){
    const blob=await toBlob(canvas,quality);
    if(blob&&blob.size<=LOGO_BYTES)return blob;
   }
   side=Math.floor(side*0.8);
  }
 }finally{image.close()}
 throw new Error('This picture could not be made small enough. Choose another one.');
}

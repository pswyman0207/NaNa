'use strict';
function matchesInput(ctx,response) {
  if(!ctx.expectation || !response) return false;
  const mode=ctx.inputMode;
  if(mode==='object_without_reference_v1' || mode==='pet_selected_reference_v1')
    return ctx.expectation.inputMode===mode && response.inputMode===mode &&
      (mode==='object_without_reference_v1' ? ctx.referencePayload===null :
        ctx.expectation.petReference?.contentHash===ctx.referencePayload?.contentHash && Boolean(ctx.referencePayload));
  const ref=ctx.referencePayload;
  return !Object.hasOwn(ctx,'inputMode') && !Object.hasOwn(ctx.expectation,'inputMode') &&
    !Object.hasOwn(response,'inputMode') && ref?.kind==='selected_human_reference_photo_v1' &&
    ref.referenceOnly===true && ['gallery','upload'].includes(ref.sourceKind) &&
    typeof (ref.sourceKind==='gallery'?ref.galleryAssetId:ref.assetId)==='string' &&
    /^[a-f0-9]{64}$/.test(ref.contentHash) && ref.mime===ctx.referenceMime &&
    Number.isSafeInteger(ref.byteLength) && ref.byteLength>0 && ref.byteLength===ctx.referenceLength;
}
module.exports={matchesInput};

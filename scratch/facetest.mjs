import { loadFaceModels, analyzeFace } from "../src/utils/faceService.js";
import fs from "fs";
const t=Date.now();
await loadFaceModels(); console.log("models loaded ms", Date.now()-t);
const f=process.argv[2];
if(f){const t2=Date.now(); const a=await analyzeFace(f); console.log(a.status, a.yaw, a.faceRatio, "ms",Date.now()-t2);}
process.exit(0);

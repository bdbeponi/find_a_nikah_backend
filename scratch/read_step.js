import fs from 'fs';
import readline from 'readline';

const rl = readline.createInterface({
  input: fs.createReadStream('C:/Users/mshak_iyvfoiw/.gemini/antigravity/brain/e6f57551-5e2d-451d-83c6-03fede0e8272/.system_generated/logs/transcript_full.jsonl')
});

let count = 0;
rl.on('line', (line) => {
  count++;
  if (count === 1469) {
    const data = JSON.parse(line);
    fs.writeFileSync('scratch/step1469.txt', data.content);
    console.log('Saved step 1469 content to scratch/step1469.txt');
    process.exit(0);
  }
});


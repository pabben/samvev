import { DomainError } from "@samvev/core";
import { pool } from "../db.ts";
import { assistantAccessService } from "./service.ts";

function option(name:string):string|undefined{
  const index=process.argv.indexOf(name);if(index<0)return undefined;
  const value=process.argv[index+1];if(!value||value.startsWith("--"))throw new Error(`Missing value for ${name}`);return value;
}
async function stdinHash():Promise<string>{
  if(process.stdin.isTTY)throw new Error("Token hash must be piped on stdin");
  let value="";for await(const chunk of process.stdin){value+=String(chunk);if(value.length>256)throw new Error("Token hash input is too long");}
  const hash=value.trim();if(!/^[a-f0-9]{64}$/.test(hash))throw new Error("Token hash must be 64 lowercase hexadecimal characters");return hash;
}
function twelveMonthsFromNow():Date{const now=new Date(),year=now.getUTCFullYear()+1,month=now.getUTCMonth(),day=Math.min(now.getUTCDate(),new Date(Date.UTC(year,month+1,0)).getUTCDate());return new Date(Date.UTC(year,month,day,now.getUTCHours(),now.getUTCMinutes(),now.getUTCSeconds(),now.getUTCMilliseconds()));}
async function main(){
  if(process.argv[2]!=="issue")throw new Error("Usage: assistant:key issue --name NAME [--household UUID] [--expires-at ISO]");
  const name=option("--name");if(!name)throw new Error("Missing --name");
  const householdId=option("--household"),expiresText=option("--expires-at"),expiresAt=expiresText?new Date(expiresText):twelveMonthsFromNow();
  if(Number.isNaN(expiresAt.getTime()))throw new Error("Invalid --expires-at");
  const result=await assistantAccessService.issueForOperator({name,tokenHash:await stdinHash(),expiresAt,...(householdId?{householdId}:{})});
  process.stdout.write(`${JSON.stringify(result)}\n`);
}
try{await main();}catch(error){const reason=error instanceof DomainError&&typeof error.details?.reason==="string"?`: ${error.details.reason}`:"";process.stderr.write(`Assistant key issuance failed${reason}\n`);process.exitCode=1;}finally{await pool.end();}

const KEY_PARSE_PREFIX='Cannot parse privateKey:',NOT_PRIVATE_KEY='does not contain a (valid) private key';
export const STORAGE_CLOSED_CODE='SSH_CLOSED_BEFORE_READY';
function messageOf(error){return typeof error?.message==='string'?error.message:'';}
function keyProblem(error){
 const text=messageOf(error);
 if(text.startsWith(KEY_PARSE_PREFIX)&&/passphrase/i.test(text))return 'key-encrypted';
 if(text.startsWith(KEY_PARSE_PREFIX)||text.includes(NOT_PRIVATE_KEY))return 'key-invalid';
 return null;
}
function closedEarly(error){return error?.code===STORAGE_CLOSED_CODE||error?.code==='ECONNRESET'||error?.code==='EPIPE'||messageOf(error)==='Connection lost before handshake';}
function handshakeMismatch(error){return error?.level==='handshake'||messageOf(error).startsWith('Handshake failed:');}
const STORAGE_MESSAGES=Object.freeze({
 'host-key-mismatch':'Storage host fingerprint does not match. Verify the fingerprint for the selected SSH port before retrying.',
 'auth-failed':'Storage authentication failed. Check the Storage Box username and its own password (not your Hetzner account password), or the authorized SSH key.',
 'key-encrypted':'The SSH private key is protected by a passphrase. DockNest needs a key without one: create a separate key for DockNest with an empty passphrase, or remove the passphrase from a copy with ssh-keygen -p.',
 'key-invalid':'The SSH private key could not be read. Paste the whole private key file, not the .pub file, including the BEGIN and END lines and the line breaks between them.',
 dns:'Storage hostname could not be resolved. Check the hostname and try again.',
 refused:'Storage connection was refused. Check the port and whether that service is enabled.',
 timeout:'Storage connection timed out. Check External Reachability and network access to the selected port.',
 closed:'The storage server closed the SSH connection before sign-in finished. The SSH log on the storage server names the reason, for example AllowUsers or Match rules, MaxStartups or fail2ban.',
 'ssh-compat':'The storage server and DockNest share no SSH algorithm for this connection. Check the KexAlgorithms, HostKeyAlgorithms, Ciphers and MACs settings of the SSH server for the selected port.',
 'sftp-start':'SSH authentication succeeded, but SFTP could not start. Check SFTP access for this account and port.',
 other:'Storage SSH connection failed before SFTP started. Check access and SSH compatibility for the selected port.'
});
export function storageConnectionError(error,context={}){return STORAGE_MESSAGES[storageErrorClass(error,context)];}
export const SFTP_ERROR_CLASSES=Object.freeze(['host-key-mismatch','auth-failed','key-encrypted','key-invalid','dns','refused','timeout','closed','ssh-compat','sftp-start','other']);
export const S3_ERROR_CLASSES=Object.freeze(['AccessDenied','NoSuchBucket','InvalidAccessKeyId','SignatureDoesNotMatch','AuthorizationHeaderMalformed','PermanentRedirect','InvalidBucketName','ObjectLockConfigurationNotFoundError','NotImplemented','MethodNotAllowed','NotFound','SlowDown','InternalError','ServiceUnavailable','RequestTimeTooSkewed','Unreachable','other']);
export const SERVER_CHECKS=Object.freeze(['ssh','host-key','python','docker']);
export const SERVER_ERROR_CLASSES=Object.freeze(['host-key-mismatch','auth-failed','dns','refused','timeout','not-found','helper-error','other']);
export function sshErrorClass(error,{hostRejected=false}={}){
 if(hostRejected)return 'host-key-mismatch';
 if(error?.level==='client-authentication')return 'auth-failed';
 if(error?.code==='ENOTFOUND'||error?.code==='EAI_AGAIN')return 'dns';
 if(error?.code==='ECONNREFUSED')return 'refused';
 if(error?.code==='ETIMEDOUT'||error?.level==='client-timeout')return 'timeout';
 return 'other';
}
export function storageErrorClass(error,{hostRejected=false,phase='ssh'}={}){
 const ssh=sshErrorClass(error,{hostRejected});
 if(ssh!=='other')return ssh;
 if(phase==='sftp')return 'sftp-start';
 return keyProblem(error)||(closedEarly(error)?'closed':handshakeMismatch(error)?'ssh-compat':'other');
}
export const s3ErrorClass=code=>S3_ERROR_CLASSES.includes(code)?code:'other';
export function reportErrorFields(error){
 const out={};
 if(!error||typeof error!=='object')return out;
 if(error.s3Code!==undefined||error.s3Status!==undefined)out.errorClass=s3ErrorClass(error.s3Code);
 else if(SFTP_ERROR_CLASSES.includes(error.errorClass)||SERVER_ERROR_CLASSES.includes(error.errorClass))out.errorClass=error.errorClass;
 if(SERVER_CHECKS.includes(error.check))out.check=error.check;
 return out;
}
export function serverTestFailure(error){
 if(error?.hostKeyRejected===true)return {check:'host-key',errorClass:'host-key-mismatch'};
 if(error?.level||['ENOTFOUND','EAI_AGAIN','ECONNREFUSED','ETIMEDOUT','ECONNRESET','EHOSTUNREACH','ENETUNREACH'].includes(error?.code))return {check:'ssh',errorClass:sshErrorClass(error)};
 if(error?.exitCode===127)return {check:'python',errorClass:'not-found'};
 if(error?.remoteReported===true)return {check:'docker',errorClass:'helper-error'};
 if(Number.isInteger(error?.exitCode))return {check:'python',errorClass:'other'};
 return {check:'ssh',errorClass:'other'};
}

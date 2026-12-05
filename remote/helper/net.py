# <build:header>
import sys,json,subprocess,os,time,uuid,pathlib,shutil,signal,urllib.request,urllib.error,urllib.parse,tarfile,re,http.client,threading,ssl,socket,shlex,hashlib,stat,tempfile,sqlite3,io,ipaddress,posixpath,errno
from .common import (
    VERSION, diagnostic, inspect)
from .runtime import (
    current_runtime)
# </build:header>
def pinned_socket(addresses,port,timeout):
    error=OSError('No validated probe address')
    for address in addresses:
        try:return socket.create_connection((address,port),timeout)
        except OSError as failure:error=failure
    raise error
class PinnedHTTPConnection(http.client.HTTPConnection):
    def __init__(self,host,port,addresses,**kw):super().__init__(host,port,**kw);self.addresses=addresses
    def connect(self):self.sock=pinned_socket(self.addresses,self.port,self.timeout)
class PinnedHTTPSConnection(http.client.HTTPSConnection):
    def __init__(self,host,port,addresses,**kw):super().__init__(host,port,**kw);self.addresses=addresses
    def connect(self):
        sock=pinned_socket(self.addresses,self.port,self.timeout)
        try:self.sock=self._context.wrap_socket(sock,server_hostname=self.host)
        except Exception as error:note_peer_certificate(self.host,error=error);sock.close();raise
        note_peer_certificate(self.host,self.sock)
class OriginHTTPSConnection(PinnedHTTPSConnection):
    def __init__(self,host,port,**kw):super().__init__(host,port,['127.0.0.1'],**kw)

PROBE_LIMIT=256*1024
METADATA_ADDRESSES={ipaddress.ip_address(a) for a in ['169.254.169.254','169.254.170.2','fd00:ec2::254','100.100.100.200']}
THIS_NETWORK=ipaddress.ip_network('0.0.0.0/8')
NAT64=ipaddress.ip_network('64:ff9b::/96')
REFUSED_IPV6=[ipaddress.ip_network(n) for n in ['::/96','64:ff9b:1::/48','2001::/32','2001:db8::/32','100::/64']]
def embedded_ipv4(address):
    if address.version!=6:return None
    return address.sixtofour or (ipaddress.IPv4Address(int(address)&0xffffffff) if address in NAT64 else None)
class ProbePolicyError(ValueError):
    pass
def local_address(address):
    try:
        with socket.socket(socket.AF_INET6 if address.version==6 else socket.AF_INET,socket.SOCK_STREAM) as probe:probe.bind((str(address),0))
        return True
    except OSError:return False
def probe_addresses(hostname,port,domains=()):
    host=hostname.lower().rstrip('.')
    try:literal=ipaddress.ip_address(host)
    except ValueError:literal=None
    try:answers=[literal] if literal else [ipaddress.ip_address(info[4][0].split('%')[0]) for info in socket.getaddrinfo(host,port,type=socket.SOCK_STREAM)]
    except (OSError,UnicodeError):raise ValueError('Probe host could not be resolved from the source server')
    configured=not literal and host in {str(d).lower().rstrip('.') for d in domains or ()}
    chosen=[]
    for address in answers:
        address=getattr(address,'ipv4_mapped',None) or address
        if not address.is_loopback:
            embedded=embedded_ipv4(address)
            if address.version==6 and any(address in network for network in REFUSED_IPV6):raise ProbePolicyError('the URL resolves to a link-local, cloud metadata or reserved address')
            if embedded is not None:
                if embedded in METADATA_ADDRESSES or not embedded.is_global or embedded in THIS_NETWORK:raise ProbePolicyError('the URL resolves to a link-local, cloud metadata or reserved address')
                if str(address) not in chosen:chosen.append(str(address))
                continue
            if address in METADATA_ADDRESSES or address.is_link_local or address.is_multicast or address.is_unspecified or address.is_reserved or getattr(address,'is_site_local',False) or (address.version==4 and address in THIS_NETWORK):raise ProbePolicyError('the URL resolves to a link-local, cloud metadata or reserved address')
            if not address.is_global and not (configured and local_address(address)):raise ProbePolicyError('the URL resolves to a private address that does not belong to this server; use the site domain, a loopback port or a public address')
        if str(address) not in chosen:chosen.append(str(address))
    if not chosen:raise ValueError('Probe host could not be resolved from the source server')
    return chosen
def fetch(url,timeout,domains=(),redirects=5):
    allowed={str(d).lower().rstrip('.') for d in domains or ()};origin=None;previous=None;deadline=time.monotonic()+timeout
    for _ in range(redirects+1):
        parsed=urllib.parse.urlsplit(url)
        try:
            if parsed.scheme not in ['http','https'] or not parsed.hostname or parsed.username or parsed.password:raise ProbePolicyError('use an HTTP(S) URL without login details')
            host=parsed.hostname.lower().rstrip('.');origin=origin or host
            port=parsed.port or (443 if parsed.scheme=='https' else 80)
            if previous:
                scheme,last_port=previous;upgrade=scheme=='http' and parsed.scheme=='https';default=port==(443 if parsed.scheme=='https' else 80)
                if host!=origin and host not in allowed:return status,body
                if parsed.scheme!=scheme and not upgrade:return status,body
                if not ((parsed.scheme==scheme and port==last_port) or (default and (upgrade or host in allowed))):return status,body
            addresses=probe_addresses(host,port,domains)
        except ProbePolicyError:
            if previous is None:raise
            return status,body
        except ValueError:
            if previous is None:raise
            return status,body
        previous=(parsed.scheme,port)
        remaining=deadline-time.monotonic()
        if remaining<=0:raise TimeoutError('Probe exceeded its total time limit')
        if parsed.scheme=='https':connection=PinnedHTTPSConnection(parsed.hostname,port,addresses,timeout=remaining,context=ssl.create_default_context())
        else:connection=PinnedHTTPConnection(parsed.hostname,port,addresses,timeout=remaining)
        try:status,body,location=exchange(connection,urllib.parse.urlunsplit(('','',parsed.path or '/',parsed.query,'')),{'Cache-Control':'no-cache','User-Agent':'DockNest-helper/%d'%VERSION,'Accept':'*/*'},deadline)
        finally:connection.close()
        if status not in (301,302,303,307,308) or not location:return status,body
        url=urllib.parse.urljoin(url,location)
    return status,body

def exchange(connection,path,headers,deadline):
    result={}
    def work():
        try:
            connection.request('GET',path,headers=headers)
            response=connection.getresponse();result['value']=(response.status,response.read(PROBE_LIMIT),response.getheader('Location'))
        except BaseException as error:result['error']=error
    worker=threading.Thread(target=work,daemon=True);worker.start();worker.join(max(0,deadline-time.monotonic()))
    if worker.is_alive():
        try:
            if connection.sock:connection.sock.shutdown(socket.SHUT_RDWR)
        except OSError:pass
        connection.close();raise TimeoutError('Probe exceeded its total time limit')
    if 'error' in result:raise result['error']
    return result['value']

PROBE_LABELS={'health':'maintenance health URL','public':'public maintenance URL'}
def probe_policy_preflight(cfg):
    m=cfg.get('maintenance') or {};refused={}
    targets=[('health',m.get('healthUrl'))]
    if m.get('required') is True and not m.get('probeOrigin'):targets.append(('public',m.get('publicUrl')))
    for probe,url in targets:
        if not url:continue
        parsed=urllib.parse.urlsplit(url)
        try:
            if parsed.scheme not in ['http','https'] or not parsed.hostname or parsed.username or parsed.password:raise ProbePolicyError('use an HTTP(S) URL without login details')
            probe_addresses(parsed.hostname,parsed.port or (443 if parsed.scheme=='https' else 80),cfg.get('domains',()))
        except ProbePolicyError as error:refused[probe]=str(error)
        except ValueError:pass
    return refused
def skip_refused_probes(cfg):
    refused=probe_policy_preflight(cfg)
    cfg['_skippedProbes']=sorted(set(cfg.get('_skippedProbes',[]))|set(refused))
    for probe in refused:policy_fallback(probe)
    return refused
def probe_url(cfg,probe):
    if probe in cfg.get('_skippedProbes',()):return None
    return (cfg.get('maintenance') or {}).get('healthUrl' if probe=='health' else 'publicUrl')
def policy_fallback(probe):
    PROBE_POLICY_FALLBACKS.append(probe);diagnostic(phase='probe-policy-fallback',probe=probe)

def public_probe(m,domains=()):
    url=m.get('publicUrl','')
    parsed=urllib.parse.urlsplit(url)
    if parsed.scheme not in ['http','https'] or not parsed.hostname or parsed.username or parsed.password:raise ProbePolicyError('use an HTTP(S) URL without login details')
    if not m.get('probeOrigin'):return fetch(url,10,domains)
    if parsed.scheme=='https':connection=OriginHTTPSConnection(parsed.hostname,parsed.port or 443,timeout=10,context=ssl.create_default_context())
    else:connection=http.client.HTTPConnection('127.0.0.1',parsed.port or 80,timeout=10)
    try:
        path=urllib.parse.urlunsplit(('','',parsed.path or '/',parsed.query,''))
        return exchange(connection,path,{'Host':parsed.netloc,'Cache-Control':'no-cache'},time.monotonic()+10)[:2]
    finally:connection.close()

HEALTHCHECK_LIMIT=30
HEALTHCHECK_SECONDS=30
HEALTHCHECK_TOTAL_SECONDS=60
def drive_podman_healthchecks(containers):
    runtime=current_runtime()
    if runtime.engine!='podman' or not containers:return
    ids=[c for c in containers if isinstance(c,str) and re.fullmatch(r'[0-9a-f]{12,64}',c)][:HEALTHCHECK_LIMIT]
    if not ids:return
    try:records=inspect(ids)
    except Exception:return
    deadline=time.monotonic()+HEALTHCHECK_TOTAL_SECONDS
    for c in records:
        left=deadline-time.monotonic()
        if left<=0:return
        state=c.get('State') or {};health_state=state.get('Health')
        if not state.get('Running') or not isinstance(health_state,dict) or health_state.get('Status') in (None,'healthy','unhealthy'):continue
        cid=str(c.get('Id') or '')
        if not re.fullmatch(r'[0-9a-f]{64}',cid):continue
        try:runtime.cli('healthcheck','run',cid,timeout=max(1,min(HEALTHCHECK_SECONDS,int(left))))
        except (subprocess.CalledProcessError,subprocess.TimeoutExpired,OSError,ValueError):pass
def health(containers,url=None,domains=(),fallback=False):
    drive_podman_healthchecks(containers)
    for c in inspect(containers) if containers else []:
        if not c['State']['Running']: return False
        if c['State'].get('Health',{}).get('Status','healthy')!='healthy': return False
    if url:
        try:
            status,body=fetch(url,5,domains)
            if status!=200 or b'dbm-maintenance-v1' in body:return False
        except ProbePolicyError:
            if not fallback:raise
            policy_fallback('health')
        except Exception:return False
    return True

LETSENCRYPT=pathlib.Path('/etc/letsencrypt');LETSENCRYPT_LOGS=pathlib.Path('/var/log/letsencrypt')
CERT_LIMIT=25;CERT_LOG_TAIL=512*1024;CERT_LOG_FILES=5
CERT_NAME=re.compile(r'(?:\*\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+')
LINEAGE=re.compile(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}')
RENEW_FAILED=re.compile(r'Failed to renew certificate (\S+) with error')
RENEW_RESULT=re.compile(r'/live/([^/\s]+)/fullchain\.pem \((success|failure)\)')
def certificate_fact(cert,source,name):
    if not isinstance(cert,dict) or not cert.get('notAfter'):return None
    try:not_after=int(ssl.cert_time_to_seconds(cert['notAfter']))
    except (ValueError,OverflowError,TypeError):return None
    domains=[]
    for kind,value in cert.get('subjectAltName',()) or ():
        value=str(value).lower().rstrip('.')
        if kind=='DNS' and CERT_NAME.fullmatch(value) and value not in domains:domains.append(value)
    serial=str(cert.get('serialNumber',''))
    return {'source':source,'name':name,'notAfter':not_after,'domains':domains[:50],**({'serial':serial.upper()} if re.fullmatch(r'[0-9A-Fa-f]{1,64}',serial) else {})}
def note_peer_certificate(host,sock=None,error=None):
    try:
        name=str(host).lower().rstrip('.')
        if error is not None:
            if getattr(error,'verify_code',None)==10 and name not in PEER_CERTIFICATES and len(PEER_CERTIFICATES)<CERT_LIMIT:PEER_CERTIFICATES[name]={'source':'tls','name':name,'expired':True}
            return
        fact=certificate_fact(sock.getpeercert(),'tls',name)
        if fact and (name in PEER_CERTIFICATES or len(PEER_CERTIFICATES)<CERT_LIMIT):PEER_CERTIFICATES[name]=fact
    except Exception:pass
RENEW_CATEGORIES=(('rate-limited',re.compile(r'rateLimited|too many (?:certificates|failed authorizations)',re.I)),
    ('dns',re.compile(r'DNS problem|NXDOMAIN|SERVFAIL')),('connection-refused',re.compile(r'Connection refused',re.I)),
    ('timeout',re.compile(r'Timeout during connect|timed out',re.I)))
RENEW_START=re.compile(r'Processing /etc/letsencrypt/renewal/|Renewing an existing certificate')
def renewal_category(line):
    return next((name for name,pattern in RENEW_CATEGORIES if pattern.search(line)),None)
def renewal_outcomes(logs=None):
    directory=pathlib.Path(logs or LETSENCRYPT_LOGS);outcomes={}
    for index in range(CERT_LOG_FILES):
        path=directory/('letsencrypt.log'+('.%d'%index if index else ''))
        try:
            if not path.is_file():continue
            with open(path,'rb') as handle:
                modified=os.fstat(handle.fileno()).st_mtime
                size=handle.seek(0,2);handle.seek(max(0,size-CERT_LOG_TAIL));text=handle.read(CERT_LOG_TAIL).decode('utf-8','replace')
        except OSError:continue
        found={};category=None
        for line in text.splitlines():
            if RENEW_START.search(line):category=None
            category=renewal_category(line) or category
            failed=RENEW_FAILED.search(line);result=None if failed else RENEW_RESULT.search(line);match=failed or result
            if not match or not LINEAGE.fullmatch(match.group(1)):continue
            name=match.group(1)
            if failed:found[name]=('failed',category)
            elif result.group(2)=='failure':found[name]=('failed',found[name][1] if found.get(name,('',))[0]=='failed' else category)
            else:found[name]=('ok',None)
        for name,(state,reason) in found.items():outcomes.setdefault(name,(state,modified,reason))
    return outcomes
def certbot_certificates(root=None,logs=None):
    root=pathlib.Path(root or LETSENCRYPT);live=root/'live'
    decode=getattr(getattr(ssl,'_ssl',None),'_test_decode_cert',None)
    try:
        if decode is None or not live.is_dir():return []
        with os.scandir(live) as entries:names=sorted(entry.name for entry in entries if entry.is_dir() and LINEAGE.fullmatch(entry.name))[:CERT_LIMIT]
    except OSError:return []
    renewal=renewal_outcomes(logs) if names else {};facts=[]
    for name in names:
        path=live/name/'cert.pem'
        try:
            if not path.is_file() or path.stat().st_size>65536:continue
            decoded=decode(str(path));fact=certificate_fact(decoded,'certbot',name)
            if not fact:continue
            fact['renews']=(root/'renewal'/(name+'.conf')).is_file()
            if name in renewal:
                state,modified,category=renewal[name]
                if state=='failed' and modified<ssl.cert_time_to_seconds(decoded['notBefore']):state='ok'
                fact['renewal']=state
                if state=='failed':
                    fact['renewalAt']=int(modified)
                    if category:fact['renewalCategory']=category
        except Exception:continue
        facts.append(fact)
    return facts
def certificate_facts():
    try:return list(PEER_CERTIFICATES.values())[:CERT_LIMIT]+certbot_certificates()
    except Exception:return []

def container_reason(containers):
    try:
        for c in inspect(containers) if containers else []:
            name=(c.get('Name') or '').lstrip('/') or str(c.get('Id') or '')[:12]
            state=c.get('State') or {};health_state=state.get('Health') or {}
            if not state.get('Running'):return '%s is not running'%name
            if health_state.get('Status')=='starting' and not health_state.get('Log'):
                return 'the health check of %s never started, so it cannot report healthy; a rootless Podman container needs its user session'%name
            if health_state.get('Status') not in (None,'healthy'):return '%s reports %s'%(name,str(health_state.get('Status'))[:20])
    except Exception:pass
    return None
def probe_reason(url,domains=()):
    try:status,body=fetch(url,5,domains)
    except ProbePolicyError:return None
    except TimeoutError:return 'did not answer within 5 seconds'
    except ConnectionRefusedError:return 'refused the connection'
    except Exception:return 'could not be reached'
    if b'dbm-maintenance-v1' in body:return 'still shows the maintenance page'
    if status!=200:return 'returned HTTP %d instead of 200'%status
    return None
def unhealthy_reason(containers,url=None,domains=()):
    reason=container_reason(containers)
    if reason is None and url:
        reason=probe_reason(url,domains)
        if reason is not None:reason='the health URL '+reason
    return reason
def restart_reason(containers,url=None,domains=()):
    reason=unhealthy_reason(containers,url,domains)
    return None if reason is None else reason+' (watchdog remains armed, maintenance retained)'

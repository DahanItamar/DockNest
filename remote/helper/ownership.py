# <build:header>
import sys,json,subprocess,os,time,uuid,pathlib,shutil,signal,urllib.request,urllib.error,urllib.parse,tarfile,re,http.client,threading,ssl,socket,shlex,hashlib,stat,tempfile,sqlite3,io,ipaddress,posixpath,errno
from .runtime import (
    RuntimeRefused, translate_id)
# </build:header>
OWNERSHIP_LIMIT=2000000
OWNERSHIP_SECONDS=120
OWNERSHIP_SAMPLES=20
OWNERSHIP_CATEGORIES=('owner','group','mode','type','symlink','hardlink','missing')
OWNERSHIP_WORDS={'owner':('owner','owners'),'group':('group','groups'),'mode':('mode','modes'),'type':('type','types'),'symlink':('link target','link targets'),'hardlink':('hard link','hard links'),'missing':('missing','missing')}
OWNERSHIP_UNSAFE=re.compile('[\x00-\x1f\x7f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]')
OWNERSHIP_CAPABILITY='SCHILY.xattr.security.capability'
OWNERSHIP_SETID=stat.S_ISUID|stat.S_ISGID
OWNERSHIP_LISTED='YND'
OWNERSHIP_CLOCK_EVERY=1000
def ownership_state(clock=time.monotonic):
    return {'compared':0,'counts':{name:0 for name in OWNERSHIP_CATEGORIES},'stripped':{'setuid':0,'setgid':0,'capability':0},'samples':[],'partial':False,'deadline':clock()+OWNERSHIP_SECONDS,'clock':clock}
def ownership_text(value,limit):
    return OWNERSHIP_UNSAFE.sub('',str(value))[:limit]
def archive_entry(member):
    kind='hardlink' if member.islnk() else 'link' if member.issym() else 'folder' if member.isdir() else 'file' if member.isfile() else None
    return (kind,member.uid,member.gid,member.mode&0o7777,member.linkname if kind in ('link','hardlink') else None,OWNERSHIP_CAPABILITY in member.pax_headers)
def expected_entries(archives,state):
    entries={};children={}
    def drop(path):
        pending=[path]
        while pending:
            current=pending.pop()
            entries.pop(current,None)
            pending.extend(current+'/'+name for name in children.pop(current,()))
    read=0
    for archive in archives:
        with tarfile.open(archive,'r:') as tar:
            while True:
                if read%OWNERSHIP_CLOCK_EVERY==0:
                    tar.members.clear()
                    if state['clock']()>state['deadline']:
                        state['partial']=True;return entries
                member=tar.next()
                if member is None:break
                read+=1
                name=posixpath.normpath(member.name)
                dumpdir=member.pax_headers.get('GNU.dumpdir') if member.isdir() else None
                if isinstance(dumpdir,str):
                    listed={entry[1:] for entry in dumpdir.split('\0') if entry and entry[0] in OWNERSHIP_LISTED}
                    for child in [child for child in children.get(name,()) if child not in listed]:
                        children[name].discard(child);drop(name+'/'+child)
                entry=archive_entry(member)
                if entry[0]!='folder':
                    for child in children.pop(name,()):drop(name+'/'+child)
                if name not in entries and len(entries)>=OWNERSHIP_LIMIT:
                    state['partial']=True;continue
                entries[name]=entry
                parent,_,leaf=name.rpartition('/')
                if parent:children.setdefault(parent,set()).add(leaf)
    return entries
def kind_of(mode):
    return 'folder' if stat.S_ISDIR(mode) else 'link' if stat.S_ISLNK(mode) else 'file' if stat.S_ISREG(mode) else 'other'
def ownership_note(state,category,display,expected,actual):
    state['counts'][category]+=1
    if len(state['samples'])<OWNERSHIP_SAMPLES:state['samples'].append({'category':category,'path':ownership_text(display,200),'expected':ownership_text(expected,40),'actual':ownership_text(actual,40)})
def expected_id(value,translation,kind):
    if translation is None:return value
    try:return translate_id(value,translation[0],translation[1],kind)
    except RuntimeRefused:return value
def ownership_reachable(root,name,folders,stat_of):
    parts=name.split('/')
    for index in range(1,len(parts)):
        prefix='/'.join(parts[:index])
        folder=folders.get(prefix)
        if folder is None:
            try:folder=stat.S_ISDIR(stat_of(os.path.join(str(root),*parts[:index])).st_mode)
            except (FileNotFoundError,NotADirectoryError):folder=False
            folders[prefix]=folder
        if not folder:return False
    return True
def compare_entry(state,root,name,display,expected,translation,stat_of,read_link,folders):
    kind,uid,gid,mode,link,capability=expected
    path=os.path.join(str(root),*name.split('/'))
    if not ownership_reachable(root,name,folders,stat_of):
        ownership_note(state,'missing',display,kind,'missing');return
    try:info=stat_of(path)
    except (FileNotFoundError,NotADirectoryError):
        folders[name]=False
        ownership_note(state,'missing',display,kind,'missing');return
    folders[name]=stat.S_ISDIR(info.st_mode)
    if kind=='hardlink':
        link=posixpath.normpath(link) if link else ''
        if not link or link.startswith('/') or link.split('/')[0]=='..' or not ownership_reachable(root,link,folders,stat_of):
            ownership_note(state,'hardlink',display,'linked','separate');return
        try:target=stat_of(os.path.join(str(root),*link.split('/')))
        except (FileNotFoundError,NotADirectoryError):
            ownership_note(state,'hardlink',display,'linked','separate');return
        if (info.st_dev,info.st_ino)!=(target.st_dev,target.st_ino):ownership_note(state,'hardlink',display,'linked','separate')
        return
    actual=kind_of(info.st_mode)
    if actual!=kind:
        ownership_note(state,'type',display,kind,actual);return
    owner=expected_id(uid,translation,'uid')
    if owner!=info.st_uid:ownership_note(state,'owner',display,owner,info.st_uid)
    group=expected_id(gid,translation,'gid')
    if group!=info.st_gid:ownership_note(state,'group',display,group,info.st_gid)
    if kind=='link':
        target=read_link(path)
        if target!=link:ownership_note(state,'symlink',display,link,target)
        return
    current,wanted=stat.S_IMODE(info.st_mode),mode
    if kind=='file':
        if capability:state['stripped']['capability']+=1
        if mode&OWNERSHIP_SETID and not current&OWNERSHIP_SETID:
            if mode&stat.S_ISUID:state['stripped']['setuid']+=1
            if mode&stat.S_ISGID:state['stripped']['setgid']+=1
            wanted=mode&~OWNERSHIP_SETID
    if current!=wanted:ownership_note(state,'mode',display,'%04o'%wanted,'%04o'%current)
def ownership_compare(state,archives,root,destination,translation=None,stat_of=os.lstat,read_link=os.readlink):
    if state['partial']:return state
    entries=expected_entries(archives if isinstance(archives,list) else [archives],state)
    label=str(destination or '').strip('/')
    folders={}
    for name,expected in entries.items():
        if state['clock']()>state['deadline']:
            state['partial']=True;return state
        if expected[0] is None:continue
        parts=name.split('/')[1:]
        display=posixpath.join(label,*parts) if parts else (label or '.')
        compare_entry(state,root,name,display,expected,translation,stat_of,read_link,folders)
        state['compared']+=1
    return state
def ownership_summary(state):
    return {'compared':state['compared'],'differences':sum(state['counts'].values()),'partial':state['partial'],'counts':dict(state['counts']),'stripped':dict(state['stripped']),'samples':list(state['samples'])}
def ownership_status(summary):
    return 'passed' if not summary['differences'] and not summary['partial'] else 'noted'
def ownership_detail(summary):
    parts=['%s %s compared'%('{:,}'.format(summary['compared']),'file' if summary['compared']==1 else 'files')]
    if summary['differences']:
        words=['%d %s'%(n,OWNERSHIP_WORDS[name][0 if n==1 else 1]) for name,n in summary['counts'].items() if n]
        parts.append('%d %s: %s'%(summary['differences'],'difference' if summary['differences']==1 else 'differences',', '.join(words)))
    else:parts.append('no differences in the files compared' if summary['partial'] else 'owners and permissions match')
    for key,word in (('setuid','setuid removed'),('setgid','setgid removed'),('capability','capabilities removed')):
        if summary['stripped'][key]:parts.append('%s %d'%(word,summary['stripped'][key]))
    if summary['partial']:parts.append('stopped at the size or time limit')
    return '; '.join(parts)

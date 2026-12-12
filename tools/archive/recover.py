#!/usr/bin/env python3
"""Bounded public artifact recovery; checks exact SHA-256 before retaining bytes."""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import hashlib
import json
from pathlib import Path
import time
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError
from snapshot import digest, safe_path


def recover(entry, destination):
    path = safe_path(destination, entry['path'])
    if path.exists():
        actual = digest(path)
        if actual['sha256'] == entry['sha256'] and (entry['bytes'] is None or actual['bytes'] == entry['bytes']):
            return {'path':entry['path'],'status':'verified-existing',**actual}
        raise ValueError('Existing file does not match recovery plan')
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_name(path.name + '.partial')
    if part.exists(): raise ValueError('Partial file already exists; inspect before retry')
    started = time.monotonic()
    total=0; sha=hashlib.sha256()
    try:
        req=Request(entry['url'],headers={'User-Agent':'OldModels-Archive/1.0'})
        with urlopen(req,timeout=90) as response, part.open('xb') as out:
            while True:
                chunk=response.read(4*1024*1024)
                if not chunk:break
                total+=len(chunk)
                if total>entry['maximum_bytes']:raise ValueError('Byte limit exceeded')
                if time.monotonic()-started>1800:raise TimeoutError('30-minute file deadline')
                sha.update(chunk);out.write(chunk)
        if sha.hexdigest()!=entry['sha256'] or (entry['bytes'] is not None and total!=entry['bytes']):
            raise ValueError('Checksum or size mismatch')
        part.rename(path)
        # Independently read retained file after the streamed network checksum.
        if digest(path)['sha256']!=entry['sha256']:raise ValueError('Retained checksum mismatch')
        return {'path':entry['path'],'status':'verified','sha256':entry['sha256'],'bytes':total,'seconds':round(time.monotonic()-started,2)}
    except (HTTPError,URLError,TimeoutError,ValueError,OSError) as error:
        # No response bodies or redirected URLs in reports.
        if part.exists():part.unlink()
        return {'path':entry['path'],'status':'failed','error_type':type(error).__name__,'http_status':getattr(error,'code',None),'bytes_received':total}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('plan',type=Path);parser.add_argument('destination',type=Path)
    parser.add_argument('--report',required=True,type=Path)
    parser.add_argument('--workers',type=int,choices=[1,2,3],default=3)
    args=parser.parse_args();plan=json.loads(args.plan.read_text())
    entries=plan['entries']
    if sum(e['maximum_bytes'] for e in entries)>min(plan['maximum_total_bytes'],35000000000):raise ValueError('Total plan exceeds 35GB')
    paths=[e['path'] for e in entries]
    if len(paths)!=len(set(paths)):raise ValueError('Duplicate destination')
    args.destination.mkdir(parents=True,exist_ok=True)
    results=[]
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures=[pool.submit(recover,e,args.destination.absolute()) for e in entries]
        for future in as_completed(futures):
            result=future.result();results.append(result)
            print(json.dumps(result),flush=True)
            args.report.write_text(json.dumps({'results':results,'completed':len(results),'planned':len(entries)},indent=2)+'\n')

if __name__=='__main__':main()

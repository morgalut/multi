import pathlib,json,hashlib,subprocess,runpy,io,contextlib,sys
folder=pathlib.Path(sys.argv[1]);file=pathlib.Path(sys.argv[2]) if len(sys.argv)>2 else folder/'candidate'/'main.py';checks=[];proof={'status':'failed','files':[{'path':'main.py','sha256':hashlib.sha256(file.read_bytes()).hexdigest()}],'checks':checks,'execution':'actual /usr/bin/python3, approved applied file; tests do not write source' if len(sys.argv)>2 else 'actual /usr/bin/python3, reviewed immutable candidate; tests do not write source'}
try:
 compile(file.read_text(),str(file),'exec');checks.append('actual Python compilation passes')
 completed=subprocess.run(['/usr/bin/python3','-I','-B',str(file)],capture_output=True,text=True,timeout=5);assert completed.returncode==0;checks.append('script executes successfully');assert completed.stdout=='Hello, world!\n';checks.append('executing prints exactly Hello, world!');assert completed.stderr=='';checks.append('execution has no stderr')
 output=io.StringIO()
 with contextlib.redirect_stdout(output):module=runpy.run_path(str(file),run_name='reviewed_import')
 assert output.getvalue()=='';checks.append('import does not print');assert module['greet']('Ada')=='Hello, Ada!';checks.append('greet API handles Ada');assert module['greet']('world')=='Hello, world!';checks.append('greet API handles world');assert module['greet']('')=='Hello, !';checks.append('greet API handles an empty name');assert module['greet']('A"da')=='Hello, A"da!';checks.append('greet preserves quoted input');proof['status']='passed'
except Exception as error:proof['error']=str(error)
(folder/('applied-runtime-proof.json' if len(sys.argv)>2 else 'reviewed-runtime-proof.json')).write_text(json.dumps(proof,indent=2)+'\n');print(json.dumps(proof))

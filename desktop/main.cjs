/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
const {app,BrowserWindow,dialog,ipcMain,protocol,net,shell,nativeImage,session,screen,clipboard}=require('electron');
const path=require('node:path');
const fs=require('node:fs/promises');
const {spawn}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {pathToFileURL}=require('node:url');
const {openStorage,registerStorage}=require('./storage-service.cjs');
const {createHost}=require('./host.cjs');
const {createImportSelections,registerImportSelectionIpc}=require('./import-selection.cjs');
const {createWatchedFolders}=require('./watched-folders.cjs');
const {createAgentAccess}=require('./agent-access.cjs');
const {agentPrompt}=require('./agent-prompt.cjs');
const {commandId,createLocalAgent}=require('./local-agent.cjs');
const {THEME_BACKGROUNDS}=require('./themes.cjs');
const {createRenderer}=require('./previews.cjs');
const {createMediaResponse}=require('./media.cjs');
const {registerNativeDrag}=require('./native-drag.cjs');
const {registerStageDrag,createNativeTargetProbe}=require('./stage-drag.cjs');
const {createWindowMode}=require('./window-mode.cjs');
const {createGifPoster}=require('./gif-poster.cjs');
const {createDocumentImportReceiver}=require('./document-import.cjs');
const {createUpdateChecker,registerUpdateIpc}=require('./update-check.cjs');
const {createSkinController}=require('./skin.cjs');
const {createConfirmationBroker}=require('./confirmation-broker.cjs');
const {createPluginUpdater}=require('./plugin-update.cjs');
const {createUpdateDownloader}=require('./update-download.cjs');
const {createUpdateService}=require('./update-service.cjs');
const {resolveManagedPath}=require('../core/bridge.cjs');
protocol.registerSchemesAsPrivileged([{scheme:'anshelf',privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true}}]);
let win,host,storage,documentImports,updates,skin,confirmations,updateService,importSelections,disposeImportSelections,watchedFolders,agentAccess,localAgent;
async function openAnimateFile(file){
  const executable=process.env.ANSHELF_ANIMATE_EXE;
  if(executable){
    if(!path.isAbsolute(executable)||path.extname(executable).toLowerCase()!=='.exe')throw new Error('配置的 Animate 程序无效');
    let valid=false;try{valid=(await fs.stat(executable)).isFile();}catch{}
    if(!valid)throw new Error('配置的 Animate 程序无效');
    await new Promise((resolve,reject)=>{const child=spawn(executable,[file],{shell:false,detached:true,stdio:'ignore',windowsHide:true});child.once('error',reject);child.once('spawn',()=>{child.unref();resolve();});});
    return true;
  }
  const error=await shell.openPath(file);
  if(error)throw new Error('无法在 AN 中打开素材：'+error+'。请检查 FLA 默认关联，或设置 ANSHELF_ANIMATE_EXE。');
  return true;
}
const IMPORT_PICKERS={
  ordinary:{title:'导入普通素材',name:'Adobe Animate 素材',extensions:['fla']},
  effect:{title:'导入特效素材',name:'Adobe Animate 素材',extensions:['fla']},
  audio:{title:'导入音频',name:'音频文件',extensions:['mp3','wav','ogg','flac']},
  image:{title:'导入图片素材',name:'图片文件',extensions:['png','jpg','jpeg','webp','gif']}
};
async function pickImportFiles({mode='ordinary'}={}){
  if(typeof mode!=='string'||!Object.hasOwn(IMPORT_PICKERS,mode))throw new Error('导入模式无效');
  const configured=IMPORT_PICKERS[mode];
  const result=await dialog.showOpenDialog(win,{title:configured.title,properties:['openFile','multiSelections'],filters:[{name:configured.name,extensions:configured.extensions}]});
  return result.canceled?[]:result.filePaths;
}
async function pickImportFolder({mode='ordinary'}={}){
  if(typeof mode!=='string'||!Object.hasOwn(IMPORT_PICKERS,mode))throw new Error('导入模式无效');
  const result=await dialog.showOpenDialog(win,{title:IMPORT_PICKERS[mode].title+'文件夹',properties:['openDirectory']});
  return result.canceled?[]:result.filePaths;
}
const localCommand=process.platform==='win32'?commandId(process.argv):null;
const primary=app.requestSingleInstanceLock({localCommand});
if(!primary)app.quit();
app.commandLine?.appendSwitch('disable-gpu-shader-disk-cache');
app.commandLine?.appendSwitch('disable-http-cache');
function showWindow(){
  if(!win||win.isDestroyed())return;
  if(win.isMinimized())win.restore();
  win.show();win.focus();
}
const ready=primary&&app.whenReady().then(async()=>{
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_request,callback)=>callback({cancel:true}));
  const base=path.join(app.getPath('appData'),'AnShelf');
  let movingWindow;
  const labels = {scanning:'检查文件',copying:'迁移素材',verifying:'核对内容',cleaning:'整理旧目录'};
  let lastLabel;
  async function onProgress({ phase, done, total }) {
    if (!movingWindow) {
      movingWindow = new BrowserWindow({ width:410, height:152, autoHideMenuBar:true, resizable:false,
        closable:false, maximizable:false, backgroundColor:'#202125',
        webPreferences:{ sandbox:true, contextIsolation:true, nodeIntegration:false } });
      const content = '<meta charset="utf-8"><body style="font:15px system-ui;color:#eee;background:#202125;padding:20px">正在搬迁素材库，完成后将自动打开管理器。</body>';
      await movingWindow.loadURL('data:text/html;charset=UTF-8,' + encodeURIComponent(content));
    }
    const percent = total ? Math.floor(done / total * 100) : 0;
    const label = labels[phase] + (total ? '  ' + percent + '%' : '');
    if (lastLabel === label || movingWindow.isDestroyed()) return;
    lastLabel = label;
    movingWindow.setTitle(label);
    movingWindow.setProgressBar(total ? done / total : 2);
  }
  const root=process.env.ANSHELF_DATA_DIR || await openStorage({app,base,dialog,onProgress});
  win=new BrowserWindow({width:1480,height:940,minWidth:850,minHeight:600,frame:false,icon:path.join(__dirname,'icon.ico'),backgroundColor:'#171520',title:'安安素材管理器',autoHideMenuBar:true,webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,sandbox:true,nodeIntegration:false}});
  movingWindow?.destroy();
  const reportWindowActivity=()=>{if(!win.isDestroyed())win.webContents.send('shelf:window-activity',win.isFocused()&&!win.isMinimized()&&win.isVisible());};
  for(const event of ['blur','minimize','hide','focus','restore','show'])win.on?.(event,reportWindowActivity);
  const windowMode=createWindowMode(win);
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  win.webContents.on('will-navigate',(event,url)=>{if(!url.startsWith('file:'))event.preventDefault();});
  updates=createUpdateChecker({version:app.getVersion()});
  confirmations=createConfirmationBroker({ipcMain,webContents:win.webContents});
  const pluginUpdater=createPluginUpdater({directory:app.isPackaged?path.join(process.resourcesPath,'AnimatePlugin'):path.join(app.getAppPath(),'plugin')});
  for(const [channel,action] of Object.entries({'shelf:plugin-status':()=>pluginUpdater.status(),'shelf:plugin-install':()=>pluginUpdater.install()}))ipcMain.handle(channel,async event=>{if(event.sender!==win.webContents)throw new Error('操作不允许');return action();});
  registerUpdateIpc({ipcMain,webContents:win.webContents,checker:updates,openExternal:url=>shell.openExternal(url)});
  updateService=createUpdateService({version:app.getVersion(),mode:app.isPackaged?(process.env.PORTABLE_EXECUTABLE_FILE?'portable':'installed'):null,
    downloader:createUpdateDownloader({directory:path.join(root,'updates')}),
    onProgress:progress=>{if(!win.isDestroyed())win.webContents.send('shelf:update-progress',progress);},
    launch:async result=>{
      // PowerShell cannot read inside app.asar. Extract only this bundled helper
      // beside the verified download; no renderer-supplied path is accepted.
      const helper=path.join(path.dirname(result.file),'launch-update-'+randomUUID()+'.ps1');
      await fs.writeFile(helper,await fs.readFile(path.join(__dirname,'launch-update.ps1')),{flag:'wx'});
      await new Promise((resolve,reject)=>{
        const child=spawn('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',helper,'-ManagerProcessId',String(process.pid),'-UpdateExecutable',result.file,'-ExpectedSha256',result.hash],{shell:false,detached:true,windowsHide:true,stdio:'ignore'});
        child.once('error',reject);child.once('spawn',()=>{child.unref();resolve();});
      });
    },reveal:file=>shell.showItemInFolder(file),quit:()=>app.quit()});
  for(const [channel,action] of Object.entries({'shelf:update-download':()=>updateService.download(),'shelf:update-cancel':()=>updateService.cancel(),'shelf:update-launch':()=>updateService.launch(),'shelf:update-reveal':()=>updateService.reveal()}))ipcMain.handle(channel,async event=>{if(event.sender!==win.webContents)throw new Error('操作不允许');return action();});
  skin=await createSkinController({root,pickFile:async()=>{const r=await dialog.showOpenDialog(win,{title:'选择皮肤底图或视频',properties:['openFile'],filters:[{name:'图片、动图和视频',extensions:['png','jpg','jpeg','webp','gif','mp4','webm']}]});return r.canceled?[]:r.filePaths;}});
  for(const [method,action] of Object.entries({getSkin:()=>skin.get(),selectSkin:()=>skin.select(),updateSkin:patch=>skin.update(patch),resetSkin:()=>skin.reset()})){
    ipcMain.handle('shelf:'+method,async(event,...args)=>{if(event.sender!==win.webContents)throw new Error('操作不允许');return action(...args);});
  }
  host=await createHost({root,convertToPng:async file=>{const image=nativeImage.createFromPath(file);if(image.isEmpty())throw new Error('图片解码失败');return image.toPNG();},render:createRenderer(root),createPoster:createGifPoster({BrowserWindow,ipcMain,nativeImage}),validateImage:async file=>{const image=nativeImage.createFromPath(file);if(image.isEmpty())return false;const size=image.getSize();return size.width>0&&size.height>0&&size.width<=20000&&size.height<=20000;},
    pickFiles:pickImportFiles,
    pickFolder:pickImportFolder,
    pickPreviewFile:async({name})=>{const r=await dialog.showOpenDialog(win,{title:`更换“${name}”的预览图`,properties:['openFile'],filters:[{name:'预览图片',extensions:['png','jpg','jpeg','webp','gif']}]});return r.canceled?[]:r.filePaths;},
    compact:async()=>windowMode.toggleCompact(),
    openInAnimate:openAnimateFile,
    revealFile:async file=>{shell.showItemInFolder(file);},
    pickDuplicateFolder:async()=>{const r=await dialog.showOpenDialog(win,{title:'原文件夹不可用，请选择新文件的保存位置',properties:['openDirectory','createDirectory']});return r.canceled?[]:r.filePaths;},
    confirmDuplicate:({name,categoryLabel='沿用原分类'})=>confirmations.request({title:'复制并加入素材库',message:`请您确认：为“${name}”创建一份独立的新素材？`,detail:'复制目标分类：'+categoryLabel+'。确认后在素材库中新增独立文件，保留素材类型、标签和预览设置。'+String.fromCharCode(10,10)+'新素材不继承收藏或点赞；以后修改新素材，不会影响原素材。不在外部原文件夹额外复制文件。',confirmLabel:'确认复制并入库',cancelLabel:'暂不复制'}),
    setTheme:async(theme)=>{win.setBackgroundColor(THEME_BACKGROUNDS[theme]);return theme;},
    windowAction:async(action)=>windowMode.action(action),
    openPluginFolder:async()=>{const error=await shell.openPath(app.isPackaged?path.join(process.resourcesPath,'AnimatePlugin'):path.join(app.getAppPath(),'plugin'));if(error)throw new Error('无法打开 AN 面板文件夹：'+error);return true;}});
  storage=registerStorage({ipcMain,win,host,base,shell,app,dialog});
  let lastCheck=0;
  function checkSources(){
    if(!host?.checkSources || Date.now()-lastCheck<3000)return;
    lastCheck=Date.now();
    void host.checkSources().catch(error=>{
      if(!win.isDestroyed())win.webContents.send('shelf:drag-error','原文件检查失败 · '+error.message);
    });
  }
  win.on?.('focus',checkSources);
  importSelections=createImportSelections({excludedRoot:root,pickFiles:pickImportFiles,pickFolder:pickImportFolder,importPaths:(paths,options)=>host.api.importPaths(paths,options)});
  const showSearch=async query=>{
    if(!win||win.isDestroyed())throw new Error('素材管理器窗口未就绪');
    showWindow();
    win.webContents.send('shelf:agent-search',query);
  };
  agentAccess=createAgentAccess({host,version:app.getVersion(),showSearch});
  if(process.platform==='win32'&&process.env.LOCALAPPDATA){
    localAgent=createLocalAgent({host,commands:path.join(process.env.LOCALAPPDATA,'AnShelf-Agent-Commands'),showSearch});
  }
  ipcMain.handle('shelf:agent-access',async(event,action)=>{
    if(event.sender!==win.webContents||event.senderFrame!==win.webContents.mainFrame)throw new Error('操作不允许');
    switch(action){
      case 'status': break;
      case 'copy':
        await agentAccess.enable();
        clipboard.writeText(agentPrompt(agentAccess.connection()));
        break;
      case 'stop': await agentAccess.disable(); break;
      case 'pick': {
        const picked=await dialog.showOpenDialog(win,{title:'选取允许 Agent 导入素材的文件夹',properties:['openDirectory','createDirectory']});
        if(!picked.canceled)await agentAccess.setImportDirectory(picked.filePaths[0]);
        break;
      }
      case 'clear': await agentAccess.setImportDirectory(null); break;
      default: throw new Error('操作不允许');
    }
    const state=agentAccess.status();
    return {...state,localCommands:app.isPackaged&&Boolean(localAgent),promptPreview:state.enabled?agentPrompt({url:state.url}):null};
  });
  const watchedReady=createWatchedFolders({root,importPaths:(paths,options)=>host.api.importPaths(paths,options),onAdded:count=>{
    if(!win.isDestroyed())win.webContents.send('shelf:import-notice',`监控文件夹已自动导入 ${count} 份素材`);
  }}).then(service=>{watchedFolders=service;return {service};},error=>({error}));
  ipcMain.handle('shelf:watched-folders',async(event,action,id)=>{
    if(event.sender!==win.webContents||event.senderFrame!==win.webContents.mainFrame)throw new Error('操作不允许');
    const {service,error}=await watchedReady;
    if(error)throw new Error('无法读取监控文件夹配置：'+error.message);
    switch(action){
      case 'list': return service.list();
      case 'add': {
        const picked=await dialog.showOpenDialog(win,{title:'选取长期监控的素材下载文件夹',properties:['openDirectory','createDirectory']});
        return picked.canceled?service.list():service.add(picked.filePaths[0]);
      }
      case 'pause': return service.setEnabled(id,false);
      case 'resume': return service.setEnabled(id,true);
      case 'remove': return service.remove(id);
      case 'retry': return service.retry(id);
      default: throw new Error('操作不允许');
    }
  });
  disposeImportSelections=registerImportSelectionIpc({ipcMain,webContents:win.webContents,selections:importSelections});
  protocol.handle('anshelf',request=>{try{const url=new URL(request.url);if(url.hostname==='skin')return skin.respond(request);if(url.hostname==='media')return createMediaResponse(request,host.library);const id=decodeURIComponent(url.pathname.slice(1));if(!/^[\w-]{1,128}$/.test(id))return new Response('',{status:404});let preview;if(url.hostname==='poster'){const asset=host.library.getAsset(id);if(!asset?.previewPosterPath)return new Response('',{status:404});preview=resolveManagedPath(host.library.root,asset.previewPosterPath,'previews');if(path.extname(preview).toLowerCase()!=='.png')return new Response('',{status:404});}else if(url.hostname==='preview')preview=host.library.previewPath(id);else return new Response('',{status:404});if(!preview)return new Response('',{status:404});return net.fetch(pathToFileURL(preview).toString());}catch{return new Response('',{status:404});}});
  ipcMain.handle('shelf:call',async(event,method,args)=>{if(event.sender!==win.webContents||typeof method!=='string'||!Array.isArray(args)||['importPaths','prepareDrag','sendStageDrop'].includes(method)||!Object.hasOwn(host.api,method))throw new Error('操作不允许');return host.api[method](...args);});
  registerNativeDrag({ipcMain,webContents:win.webContents,prepareDrag:id=>host.api.prepareDrag(id),createIcon:kind=>nativeImage.createFromPath(path.join(__dirname,kind==='audio'?'drag-audio.png':'icon.png')).resize({width:32,height:32}),reportError:message=>{if(!win.isDestroyed())win.webContents.send('shelf:drag-error',message);}});
  const helperPath=app.isPackaged?path.join(process.resourcesPath,'StageTarget','stage-target.exe'):path.join(__dirname,'native','stage-target.exe');
  try {
    const monitor=createNativeTargetProbe({helperPath});
    registerStageDrag({ipcMain,webContents:win.webContents,sourceWindow:win,getAsset:id=>host.library.getAsset(id),getBridgeStatus:()=>host.bridge.status(),sendStageDrop:(id,target)=>host.api.sendStageDrop(id,target),monitor,screen,getAnimatePids:()=>monitor.getAnimatePids(),onResult:result=>{if(!win.isDestroyed())win.webContents.send('shelf:stage-drag-result',result);}});
  } catch (error) { win.webContents.once?.('did-finish-load',()=>win.webContents.send('shelf:drag-error','舞台拖动暂不可用：'+String(error.message||error))); }
  await win.loadFile(path.join(__dirname,'../dist/index.html'));
  if(win.isFocused)reportWindowActivity();
  checkSources();
  documentImports=await createDocumentImportReceiver({root,importDocument:(file,options)=>host.importCurrentDocument(file,options),onResult:result=>{
    if(!win.isDestroyed())win.webContents.send('shelf:import-notice',result.ok?`AN 当前文档已${result.updated?'更新':'加入'}素材库：${result.name}`:`AN 文档加入失败：${result.error||'请重试'}`);
  }});
  return true;
}).catch(error=>{dialog.showErrorBox('安安素材管理器启动失败',error.message);app.quit();return false;});
if(primary){
  if(localCommand)void ready.then(ok=>ok&&localAgent?.handle(localCommand));
  app.on('second-instance',(_event,_argv,_cwd,data)=>{
    if(data?.localCommand){void ready.then(ok=>ok&&localAgent?.handle(data.localCommand));return;}
    showWindow();
  });
}
app.on('before-quit',()=>{storage?.close();localAgent?.close();void agentAccess?.disable();watchedFolders?.close();importSelections?.close();disposeImportSelections?.();host?.close?.();documentImports?.close();updates?.close();confirmations?.close();updateService?.close();});
app.on('window-all-closed',()=>app.quit());

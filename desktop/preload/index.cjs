'use strict';
const {contextBridge,ipcRenderer}=require('electron');

const ALLOWED_EVENTS=new Set(['open-companion','today-review','goal-plan','open-chat','activity-updated','tracking-changed','update-available','window-maximized']);

contextBridge.exposeInMainWorld('becomingDesktop',Object.freeze({
  isDesktop:true,
  platform:process.platform,
  getStatus:()=>ipcRenderer.invoke('desktop:get-status'),
  setTracking:enabled=>ipcRenderer.invoke('desktop:set-tracking',Boolean(enabled)),
  selectWorkspaceFolder:()=>ipcRenderer.invoke('desktop:select-workspace'),
  openMainWindow:action=>ipcRenderer.invoke('desktop:open-main',typeof action==='string'?action:null),
  hideQuickWindow:()=>ipcRenderer.invoke('desktop:hide-quick'),
  windowMinimize:()=>ipcRenderer.invoke('desktop:window-minimize'),
  windowToggleMaximize:()=>ipcRenderer.invoke('desktop:window-toggle-maximize'),
  windowClose:()=>ipcRenderer.invoke('desktop:window-close'),
  getWindowState:()=>ipcRenderer.invoke('desktop:window-state'),
  openExternal:url=>ipcRenderer.invoke('desktop:open-external',String(url||'')),
  getCloudConfig:()=>ipcRenderer.invoke('desktop:get-cloud-config'),
  saveCloudConfig:patch=>ipcRenderer.invoke('desktop:save-cloud-config',patch),
  checkForUpdate:()=>ipcRenderer.invoke('desktop:check-update'),
  downloadUpdate:asset=>ipcRenderer.invoke('desktop:download-update',asset),
  openDownloadedFile:filePath=>ipcRenderer.invoke('desktop:open-downloaded-file',String(filePath||'')),
  getBrowserBridgeInfo:()=>ipcRenderer.invoke('desktop:get-browser-bridge-info'),
  openExtensionFolder:()=>ipcRenderer.invoke('desktop:open-extension-folder'),
  onDesktopEvent(listener){
    if(typeof listener!=='function')return ()=>{};
    const handler=(_event,payload)=>{
      if(payload&&typeof payload==='object'&&ALLOWED_EVENTS.has(payload.type)){
        try{listener(payload);}catch{}
      }
    };
    ipcRenderer.on('desktop:event',handler);
    return ()=>ipcRenderer.removeListener('desktop:event',handler);
  }
}));

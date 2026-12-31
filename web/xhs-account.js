import { $, action, api, esc, external, icon, shell } from './ui.js';
import { projectLink } from './projects.mjs';

const scope='仅用于绑定小红书身份，不授予检索或读取其他用户笔记的权限。';
const consoleURL='https://openaccount.xiaohongshu.com/console/apply';
const docs='https://openaccount.xiaohongshu.com/docs/device-flow';
const instructions='也可在小红书 App 的「账号与安全 → 已授权的应用」中解除授权。';
const time=ms=>ms?new Date(ms).toLocaleString('zh-CN',{hour12:false}):'暂未核验';
const heading=(symbol,label,body)=>`<section class="xhs-head"><span>${icon(symbol,24)}</span>
  <div><h3>${esc(label)}</h3><p>${esc(body)}</p></div></section>`;
const button=(name,text,glyph='',cls='')=>action('xhs-'+name,text,glyph,cls);

export function accountController() {
  const box=$('modal');
  let version=0, timer, countdown, pending, account, statusRequest;
  const post=async (key,body={})=>(await api('xhs-account/'+key,body)).state;
  function localStatus() {
    if (!statusRequest) statusRequest=post('status').finally(()=>{statusRequest=null;});
    return statusRequest;
  }
  const live=id=>version===id && box.open && box.classList.contains('xhs');
  const screen=(body,footer='')=>shell('小红书账号',body,footer,'xhs');
  const stopTimers=()=>{clearTimeout(timer);clearInterval(countdown);};
  function cancel() {
    ++version;
    stopTimers();
    if (pending) post('cancel',{attempt:pending.attempt}).catch(()=>{});
    pending=null;
  }
  box.addEventListener('close',()=>{
    if (box.open || !box.classList.contains('xhs')) return;
    cancel();
    box.replaceChildren();
    if (location.hash==='#xiaohongshu') history.replaceState(null,'',projectLink('references'));
  });

  function show(s) {
    const notice=s.notice?`<p class="xhs-notice" role="status">${esc(s.notice)}</p>`:'';
    if (s.phase==='bound') account=s;
    if (['ready','setup','unsupported'].includes(s.phase)) account=null;
    if (s.phase==='setup') {
      screen(heading('scan','需先开通小红书 Web 授权','当前预览尚未配置获批的应用。配置完成后，这里会显示官方授权二维码。')+
        `<ol class="xhs-steps">
          <li><b>在小红书开放平台创建应用</b><p>选择「车机 / Web 应用」，申请用户基本信息权限。申请表要求填写营业执照上的公司名称。</p></li>
          <li><b>在这台电脑上配置一次</b><p>在项目目录双击「配置小红书授权.cmd」，按提示输入获批的应用 ID 和密钥。密钥仅在本机控制台输入。</p></li>
          <li><b>回到这里检查配置</b><p>用小红书 App 扫码，核对验证码后在手机确认。</p></li></ol>
          <p class="xhs-tip">${esc(scope)} <a href="${docs}" target="_blank" rel="noopener noreferrer">官方说明 ↗</a></p>`,
        external(consoleURL,'创建应用')+button('open','检查配置','refresh','primary'));
    } else if (s.phase==='ready') {
      screen(notice+heading('scan','绑定小红书账号','使用小红书 App 扫码后在手机上确认。')+
        `<p class="xhs-tip">${esc(scope)} 授权信息由当前 Windows 用户加密保存。</p>`,
        button('start','获取授权二维码','scan','primary'));
    } else if (s.phase==='bound') {
      const desc=s.needsLogin?'授权已到期，请清除本机绑定后重新扫码。':s.needsCheck?'请核验账号以刷新本机授权。':
        (s.checkedAt?'已保存在这台电脑上。':'绑定已保存，暂未获取昵称，可点击核验账号。');
      screen(notice+heading('account',s.name || '已绑定小红书账号',desc)+
        `<dl class="facts-list xhs-info"><dt>绑定时间</dt><dd>${esc(time(s.boundAt))}</dd>
        <dt>上次核验</dt><dd>${esc(time(s.checkedAt))}</dd><dt>授权范围</dt><dd>用户基本信息</dd></dl>
        <p class="xhs-tip">${esc(scope)} ${esc(instructions)}</p>
        ${button('forget','仅清除本机绑定','','plain')}`,
        button('revoke','解除平台授权','','danger')+button('check','核验账号','refresh','primary'));
    } else if (s.phase==='unsupported') {
      screen(heading('info','请使用本机 Windows 预览','此环境不支持当前的本机凭据保护，已停用账号绑定。'));
    } else {
      screen(heading('info',s.phase==='expired'?'授权二维码已过期':'未完成操作',s.error || '请检查授权状态。')+
        (account?`<p class="xhs-tip">${esc(instructions)}</p>`:''),
        s.phase==='expired'?button('start','获取新二维码','refresh','primary'):button('open','查看绑定状态','refresh','primary'));
    }
  }
  function waitForPhone(s,id) {
    stopTimers();
    const qr=s.qr || pending?.qr, userCode=s.userCode || pending?.userCode;
    const scanned=s.phase==='scanned';
    const redraw=!pending || pending.phase!==s.phase;
    pending={...s,qr,userCode};
    if (redraw) {
      const content=scanned?`<div class="xhs-scanned">${icon('check',42)}<b>已扫码</b></div>`:
        `<img class="xhs-qr" src="${esc(qr)}" alt="小红书官方账号授权二维码">`;
      screen(`<div class="xhs-device">
        <h3>${scanned?'请在手机上确认授权':'用小红书 App 扫码'}</h3>
        <p>请核对手机显示的应用名称和验证码</p>
        ${content}<div class="xhs-code">验证码 <b>${esc(userCode)}</b></div>
        <p id="xhs-countdown"></p></div><p class="xhs-tip">${esc(scope)}</p>`,
        button('cancel','取消本次授权'));
    }
    const end=Date.now()+s.ttl;
    const tick=()=>{
      if (!live(id)) return;
      const left=Math.max(0,Math.ceil((end-Date.now())/1000));
      $('xhs-countdown').textContent=left?'剩余 '+Math.floor(left/60)+' 分 '+String(left%60).padStart(2,'0')+' 秒':'正在确认授权状态…';
    };
    tick();
    countdown=setInterval(tick,1000);
    timer=setTimeout(()=>{
      if (!live(id)) return;
      if (Date.now()>=end) {cancel();show({phase:'expired',error:'请获取新的二维码。'});return;}
      execute('poll',{attempt:s.attempt},id);
    },Math.min(s.ttl,Math.max(300,s.after+75)));
  }
  async function execute(name,body,id) {
    if (name!=='poll') {
      const message=name==='start'?'正在申请官方授权二维码…':name==='revoke'?'正在解除授权…':'正在读取账号状态…';
      screen(`<div class="progress" role="status"><i class="spin"></i>${message}</div>`);
    }
    try {
      const s=name==='status'?await localStatus():await post(name,body);
      if (!live(id)) {
        if (s.attempt) post('cancel',{attempt:s.attempt}).catch(()=>{});
        return;
      }
      if (['waiting','scanned'].includes(s.phase)) {waitForPhone(s,id);return;}
      pending=null; stopTimers();show(s);
    } catch {
      if (!live(id)) return;
      cancel();
      show({phase:'error',error:'暂时无法连接账号服务，请使用本机预览并检查服务是否启动。'});
    }
  }
  function open() {cancel();return execute('status',{},version);}
  function handle(action) {
    const name=action.slice(4);
    if (name==='open') return open();
    if (name==='cancel') {box.close();return;}
    if (name==='revoke' || name==='forget') {
      const remote=name==='revoke';
      const title=remote?'解除小红书平台授权':'仅清除本机绑定';
      screen(heading('info',title,remote?'这会使此账号在本应用所有设备上的授权失效，已保存的成交记录仍会保留。':
        '只删除这台电脑保存的账号与令牌，平台授权和成交记录会保留。')+
        `<p class="xhs-tip">${esc(instructions)}</p>`,button('open','返回')+
        button('confirm-'+name,remote?'确认解除授权':'确认清除','','primary'));
      return;
    }
    if (name==='start' || ['check','confirm-revoke','confirm-forget'].includes(name)) {
      cancel();
      return execute(name.replace('confirm-',''),{binding:account?.binding},version);
    }
  }
  return {handle,open};
}

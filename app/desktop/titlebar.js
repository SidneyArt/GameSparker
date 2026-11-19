const statusText = document.getElementById('status');
document.getElementById('choose').addEventListener('click', () => void window.titleBar.chooseDirectory());
document.getElementById('refresh').addEventListener('click', () => void window.titleBar.refresh());
window.titleBar.onStatus((message, detail) => {
  statusText.textContent = message;
  statusText.title = detail;
});

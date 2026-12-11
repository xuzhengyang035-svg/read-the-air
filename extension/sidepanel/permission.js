navigator.mediaDevices.getUserMedia({ video: true, audio: true })
  .then((s) => {
    s.getTracks().forEach((t) => t.stop());
    document.getElementById('msg').textContent = 'Allowed ✓ You can close this page and press the button in the side panel again.';
  })
  .catch((e) => {
    document.getElementById('msg').textContent = 'Permission not granted (' + e.name + '). You can allow it from the icon on the left of the address bar.';
  });

// js/ui.js — the one UI primitive the views use: a toast.
export const ui = {
  toast(message, level = "info", ttl = 3000) {
    const host = document.getElementById("toast-host");
    if (!host) return;
    const t = document.createElement("div");
    t.className = `toast toast-${level}`;
    t.setAttribute("role", "status");
    t.textContent = message;
    host.appendChild(t);
    setTimeout(() => {
      t.style.opacity = "0"; t.style.transform = "translateY(6px)";
      setTimeout(() => t.remove(), 200);
    }, ttl);
  }
};

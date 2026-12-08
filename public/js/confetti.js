/**
 * Lightweight Canvas Confetti burst for Podium & Celebrations.
 */
(function () {
  const COLORS = ['#E8452C', '#1D63DC', '#D9820B', '#168A53', '#FFD166', '#14171F'];
  let particles = [];
  let animId = null;

  function resize(canvas) {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
  }

  function burst(count = 130) {
    const canvas = document.getElementById('confetti-canvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    resize(canvas);

    for (let i = 0; i < count; i++) {
      const fromLeft = i % 2 === 0;
      particles.push({
        x: fromLeft ? canvas.width * 0.2 : canvas.width * 0.8,
        y: canvas.height * 0.35,
        vx: (fromLeft ? 1 : -1) * (3 + Math.random() * 8) + (Math.random() - 0.5) * 6,
        vy: -7 - Math.random() * 11,
        size: 6 + Math.random() * 6,
        color: COLORS[Math.floor(Math.random() * COLORS.length)],
        rotation: Math.random() * Math.PI * 2,
        vRot: (Math.random() - 0.5) * 0.25,
        life: 1,
        decay: 0.006 + Math.random() * 0.007,
      });
    }

    if (!animId) {
      const loop = () => {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        for (let i = particles.length - 1; i >= 0; i--) {
          const p = particles[i];
          p.x += p.vx;
          p.y += p.vy;
          p.vy += 0.28; // gravity
          p.vx *= 0.99;
          p.rotation += p.vRot;
          p.life -= p.decay;

          if (p.life <= 0 || p.y > canvas.height + 40) {
            particles.splice(i, 1);
            continue;
          }

          ctx.save();
          ctx.globalAlpha = Math.max(0, p.life);
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rotation);
          ctx.fillStyle = p.color;
          ctx.fillRect(-p.size / 2, -p.size * 0.35, p.size, p.size * 0.7);
          ctx.restore();
        }

        if (particles.length > 0) {
          animId = requestAnimationFrame(loop);
        } else {
          animId = null;
          ctx.clearRect(0, 0, canvas.width, canvas.height);
        }
      };
      animId = requestAnimationFrame(loop);
    }
  }

  window.QuizConfetti = { burst };
})();

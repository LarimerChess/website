for (const lesson of document.querySelectorAll(".lesson")) {
  const button = lesson.querySelector("button");
  button.hidden = false;
  button.addEventListener("click", () => {
    const player = lesson.querySelector("template").content.querySelector("iframe");
    button.replaceWith(player);
    player.focus();
  });
}

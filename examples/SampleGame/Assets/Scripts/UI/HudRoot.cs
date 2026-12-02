using System;
using UnityEngine;

namespace SampleGame.UI
{
    /// <summary>
    /// Owns the bars and the tooltip; nothing else shows them.
    /// </summary>
    public class HudRoot
    {
        public HealthBar PlayerBar;
        public HealthBar TargetBar;
        public TooltipView Tooltip;

        public void BindPlayer(Health health)
        {
            if (PlayerBar != null)
            {
                PlayerBar.Bind(health);
            }
        }

        public void ShowTip(string title, string body)
        {
            Tooltip?.Show(title, body);
        }
    }
}

using UnityEngine;
using UnityEngine.UI;

namespace SampleGame.UI
{
    /// <summary>
    /// Thin Unity glue: mirrors a <see cref="HealthBar"/> onto a fill image.
    /// </summary>
    public class HealthBarView : MonoBehaviour
    {
        [SerializeField] private Image fill;
        [SerializeField] private Text label;

        private HealthBar _model;

        private void Awake()
        {
            _model = new HealthBar();
        }

        private void Update()
        {
            if (_model == null)
            {
                return;
            }

            if (fill != null)
            {
                fill.fillAmount = _model.Shown;
            }

            if (label != null)
            {
                label.text = Mathf.RoundToInt(_model.Shown * 100f) + "%";
            }
        }
    }
}

using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Threading;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Imaging;

namespace MidgardInstaller
{
    public class Program
    {
        [STAThread]
        public static int Main(string[] args)
        {
            bool silent = false;
            bool preview = false;
            string customDirArg = null;
            for (int i = 0; i < args.Length; i++)
            {
                string arg = args[i] ?? "";
                if (string.Equals(arg, "/S", StringComparison.OrdinalIgnoreCase))
                {
                    silent = true;
                }
                else if (string.Equals(arg, "--preview", StringComparison.OrdinalIgnoreCase))
                {
                    preview = true;
                }
                else if (arg.StartsWith("/D=", StringComparison.OrdinalIgnoreCase))
                {
                    customDirArg = arg.Substring(3);
                }
            }

            if (silent && !preview)
            {
                return InstallerEngine.RunSilent(customDirArg);
            }

            var app = new Application();
            var win = new InstallerWindow(customDirArg, preview);
            app.Run(win);
            return win.ExitCode;
        }
    }

    internal static class InstallerEngine
    {
        public static string ReadEmbeddedText(string resourceName, string fallback)
        {
            try
            {
                Assembly asm = Assembly.GetExecutingAssembly();
                using (Stream stream = asm.GetManifestResourceStream(resourceName))
                {
                    if (stream == null) return fallback;
                    using (var reader = new StreamReader(stream))
                    {
                        string text = reader.ReadToEnd().Trim();
                        return string.IsNullOrEmpty(text) ? fallback : text;
                    }
                }
            }
            catch
            {
                return fallback;
            }
        }

        public static BitmapImage LoadEmbeddedImage(string resourceName)
        {
            Assembly asm = Assembly.GetExecutingAssembly();
            using (Stream stream = asm.GetManifestResourceStream(resourceName))
            {
                if (stream == null) return null;
                var bmp = new BitmapImage();
                bmp.BeginInit();
                bmp.CacheOption = BitmapCacheOption.OnLoad;
                bmp.StreamSource = stream;
                bmp.EndInit();
                bmp.Freeze();
                return bmp;
            }
        }

        public static string ExtractPayload()
        {
            string tempPath = Path.Combine(
                Path.GetTempPath(),
                "midgard-payload-" + Guid.NewGuid().ToString("N") + ".exe"
            );
            Assembly asm = Assembly.GetExecutingAssembly();
            using (Stream src = asm.GetManifestResourceStream("MidgardPayload.exe"))
            {
                if (src == null)
                {
                    throw new InvalidOperationException("Pacote de instalação interno não encontrado.");
                }
                using (FileStream dst = File.Create(tempPath))
                {
                    src.CopyTo(dst);
                }
            }
            return tempPath;
        }

        public static int RunSilent(string targetDir)
        {
            string payloadPath = null;
            try
            {
                payloadPath = ExtractPayload();
                string args = "/S";
                if (!string.IsNullOrEmpty(targetDir))
                {
                    args += " /D=" + targetDir;
                }
                var psi = new ProcessStartInfo
                {
                    FileName = payloadPath,
                    Arguments = args,
                    UseShellExecute = false,
                    CreateNoWindow = true
                };
                using (Process proc = Process.Start(psi))
                {
                    proc.WaitForExit();
                    return proc.ExitCode;
                }
            }
            catch
            {
                return 1;
            }
            finally
            {
                TryDelete(payloadPath);
            }
        }

        public static void TryDelete(string path)
        {
            if (string.IsNullOrEmpty(path)) return;
            try
            {
                if (File.Exists(path)) File.Delete(path);
            }
            catch
            {
                // Ignore temp cleanup failure.
            }
        }
    }

    public class InstallerWindow : Window
    {
        public int ExitCode { get; private set; }

        private readonly string _version;
        private readonly bool _preview;
        private string _installDir;
        private bool _installing;

        private readonly Border _welcomePanel;
        private readonly Border _progressPanel;
        private readonly Border _donePanel;

        private readonly TextBlock _dirText;
        private readonly Border _progressFill;
        private readonly TextBlock _doneTitle;
        private readonly TextBlock _doneSubtitle;
        private readonly Button _launchBtn;
        private readonly Button _primaryActionBtn;
        private readonly Button _cancelBtn;

        public InstallerWindow(string initialDir, bool preview)
        {
            ExitCode = 0;
            _preview = preview;
            _version = InstallerEngine.ReadEmbeddedText("MidgardVersion.txt", "0.2.0");
            _installDir = !string.IsNullOrEmpty(initialDir)
                ? initialDir
                : Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "Programs",
                    "Midgard"
                );

            Title = "Instalação do Midgard";
            Width = 540;
            Height = 330;
            WindowStartupLocation = WindowStartupLocation.CenterScreen;
            WindowStyle = WindowStyle.None;
            AllowsTransparency = true;
            ResizeMode = ResizeMode.NoResize;
            Background = Brushes.Transparent;
            FontFamily = new FontFamily("Segoe UI");

            var root = new Border
            {
                Background = BrushFromHex("#0A0A0A"),
                BorderBrush = BrushFromHex("#1E1E1E"),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(10)
            };

            var layout = new Grid();
            layout.RowDefinitions.Add(new RowDefinition { Height = new GridLength(52) });
            layout.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
            layout.RowDefinitions.Add(new RowDefinition { Height = new GridLength(58) });

            // Top bar (draggable)
            var topBar = new Border
            {
                Background = BrushFromHex("#080808"),
                BorderBrush = BrushFromHex("#161616"),
                BorderThickness = new Thickness(0, 0, 0, 1),
                CornerRadius = new CornerRadius(10, 10, 0, 0),
                Padding = new Thickness(16, 0, 12, 0)
            };
            topBar.MouseLeftButtonDown += new MouseButtonEventHandler(OnDragWindow);

            var topGrid = new Grid();
            topGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            topGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            topGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            var logoImg = new Image
            {
                Source = InstallerEngine.LoadEmbeddedImage("MidgardLogo.png"),
                Width = 24,
                Height = 24,
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(0, 0, 10, 0)
            };
            RenderOptions.SetBitmapScalingMode(logoImg, BitmapScalingMode.HighQuality);
            Grid.SetColumn(logoImg, 0);
            topGrid.Children.Add(logoImg);

            var titleStack = new StackPanel
            {
                Orientation = Orientation.Horizontal,
                VerticalAlignment = VerticalAlignment.Center
            };
            titleStack.Children.Add(new TextBlock
            {
                Text = "Midgard",
                Foreground = Brushes.White,
                FontSize = 13,
                FontWeight = FontWeights.SemiBold,
                VerticalAlignment = VerticalAlignment.Center
            });
            var versionPill = new Border
            {
                Background = BrushFromHex("#141414"),
                BorderBrush = ArgbBrush(18, 255, 255, 255),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(6),
                Padding = new Thickness(7, 2, 7, 2),
                Margin = new Thickness(8, 0, 0, 0),
                VerticalAlignment = VerticalAlignment.Center,
                Child = new TextBlock
                {
                    Text = "v" + _version,
                    Foreground = ArgbBrush(190, 255, 255, 255),
                    FontSize = 10.5,
                    FontWeight = FontWeights.Medium
                }
            };
            titleStack.Children.Add(versionPill);
            Grid.SetColumn(titleStack, 1);
            topGrid.Children.Add(titleStack);

            var winControls = new StackPanel
            {
                Orientation = Orientation.Horizontal,
                VerticalAlignment = VerticalAlignment.Center
            };

            var minBtn = CreateWindowControlButton(
                "M12 12.75C11.5858 12.75 11.25 12.4142 11.25 12C11.25 11.5858 11.5858 11.25 12 11.25L20 11.25C20.4142 11.25 20.75 11.5858 20.75 12C20.75 12.4142 20.4142 12.75 20 12.75L12 12.75Z",
                "M4 12.75C3.58579 12.75 3.25 12.4142 3.25 12C3.25 11.5858 3.58579 11.25 4 11.25L12 11.25C12.4142 11.25 12.75 11.5858 12.75 12C12.75 12.4142 12.4142 12.75 12 12.75L4 12.75Z",
                "#FFFFFFFF"
            );
            minBtn.ToolTip = "Minimizar";
            minBtn.Margin = new Thickness(0, 0, 6, 0);
            minBtn.Click += new RoutedEventHandler(OnMinimizeClick);
            winControls.Children.Add(minBtn);

            var closeBtn = CreateWindowControlButton(
                "M4.46978 5.53045C4.17689 5.23756 4.17689 4.76269 4.46978 4.46979C4.76268 4.1769 5.23755 4.1769 5.53044 4.46979L19.5303 18.4697C19.8232 18.7626 19.8232 19.2374 19.5303 19.5303C19.2374 19.8232 18.7626 19.8232 18.4697 19.5303L4.46978 5.53045Z",
                "M5.53717 19.5302C5.24427 19.8231 4.7694 19.8231 4.47651 19.5302C4.18361 19.2373 4.18361 18.7624 4.47651 18.4696L18.4764 4.46967C18.7693 4.17678 19.2442 4.17678 19.5371 4.46967C19.8299 4.76256 19.8299 5.23744 19.5371 5.53033L5.53717 19.5302Z",
                "#FB7185"
            );
            closeBtn.ToolTip = "Fechar";
            closeBtn.Click += new RoutedEventHandler(OnCancelClick);
            winControls.Children.Add(closeBtn);

            Grid.SetColumn(winControls, 2);
            topGrid.Children.Add(winControls);

            topBar.Child = topGrid;
            Grid.SetRow(topBar, 0);
            layout.Children.Add(topBar);

            // Body container
            var body = new Grid { Margin = new Thickness(24, 20, 24, 16) };
            Grid.SetRow(body, 1);
            layout.Children.Add(body);

            // Step 1: Welcome
            _welcomePanel = new Border { Visibility = Visibility.Visible };
            var welcomeStack = new StackPanel
            {
                VerticalAlignment = VerticalAlignment.Center
            };
            welcomeStack.Children.Add(new TextBlock
            {
                Text = "Instalar Midgard",
                Foreground = Brushes.White,
                FontSize = 19,
                FontWeight = FontWeights.SemiBold,
                HorizontalAlignment = HorizontalAlignment.Center,
                TextAlignment = TextAlignment.Center,
                Margin = new Thickness(0, 0, 0, 18)
            });

            var dirRow = new Grid
            {
                MaxWidth = 440,
                HorizontalAlignment = HorizontalAlignment.Stretch
            };
            dirRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            dirRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            var dirBox = new Border
            {
                Background = BrushFromHex("#070707"),
                BorderBrush = BrushFromHex("#202020"),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(6),
                Height = 32,
                Padding = new Thickness(10, 0, 10, 0),
                Margin = new Thickness(0, 0, 8, 0)
            };
            _dirText = new TextBlock
            {
                Text = _installDir,
                Foreground = ArgbBrush(204, 255, 255, 255),
                FontSize = 12,
                VerticalAlignment = VerticalAlignment.Center,
                TextTrimming = TextTrimming.CharacterEllipsis
            };
            dirBox.Child = _dirText;
            Grid.SetColumn(dirBox, 0);
            dirRow.Children.Add(dirBox);

            var browseBtn = CreateIconButton(
                CreateSolarIcon(
                    16,
                    "#FBBF24",
                    "M12.25 10C12.25 9.58579 12.5858 9.25 13 9.25H18C18.4142 9.25 18.75 9.58579 18.75 10C18.75 10.4142 18.4142 10.75 18 10.75H13C12.5858 10.75 12.25 10.4142 12.25 10Z",
                    "M22 14V11.7979C22 9.16554 22 7.84935 21.2305 6.99383C21.1598 6.91514 21.0849 6.84024 21.0062 6.76946C20.1506 6 18.8345 6 16.2021 6H15.8284C14.6747 6 14.0979 6 13.5604 5.84678C13.2651 5.7626 12.9804 5.64471 12.7121 5.49543C12.2237 5.22367 11.8158 4.81578 11 4L10.4497 3.44975C10.1763 3.17633 10.0396 3.03961 9.89594 2.92051C9.27652 2.40704 8.51665 2.09229 7.71557 2.01738C7.52976 2 7.33642 2 6.94975 2C6.06722 2 5.62595 2 5.25839 2.06935C3.64031 2.37464 2.37464 3.64031 2.06935 5.25839C2 5.62595 2 6.06722 2 6.94975V14C2 17.7712 2 19.6569 3.17157 20.8284C4.34315 22 6.22876 22 10 22H14C17.7712 22 19.6569 22 20.8284 20.8284C22 19.6569 22 17.7712 22 14Z"
                ),
                32,
                32,
                false
            );
            browseBtn.ToolTip = "Alterar pasta de instalação";
            browseBtn.Click += new RoutedEventHandler(OnBrowseClick);
            Grid.SetColumn(browseBtn, 1);
            dirRow.Children.Add(browseBtn);

            welcomeStack.Children.Add(dirRow);
            _welcomePanel.Child = welcomeStack;
            body.Children.Add(_welcomePanel);

            // Step 2: Progress
            _progressPanel = new Border { Visibility = Visibility.Collapsed };
            var progressStack = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
            progressStack.Children.Add(new TextBlock
            {
                Text = "Instalando Midgard...",
                Foreground = Brushes.White,
                FontSize = 17,
                FontWeight = FontWeights.SemiBold,
                HorizontalAlignment = HorizontalAlignment.Center,
                TextAlignment = TextAlignment.Center,
                Margin = new Thickness(0, 0, 0, 18)
            });

            var track = new Border
            {
                Background = BrushFromHex("#070707"),
                BorderBrush = BrushFromHex("#202020"),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(5),
                Height = 10,
                Width = 420,
                HorizontalAlignment = HorizontalAlignment.Center,
                ClipToBounds = true
            };
            _progressFill = new Border
            {
                Background = BrushFromHex("#10B981"),
                CornerRadius = new CornerRadius(4),
                HorizontalAlignment = HorizontalAlignment.Left,
                Width = 40
            };
            track.Child = _progressFill;
            progressStack.Children.Add(track);
            _progressPanel.Child = progressStack;
            body.Children.Add(_progressPanel);

            // Step 3: Done
            _donePanel = new Border { Visibility = Visibility.Collapsed };
            var doneStack = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
            _doneTitle = new TextBlock
            {
                Text = "Midgard instalado com sucesso",
                Foreground = Brushes.White,
                FontSize = 18,
                FontWeight = FontWeights.SemiBold,
                HorizontalAlignment = HorizontalAlignment.Center,
                TextAlignment = TextAlignment.Center
            };
            _doneSubtitle = new TextBlock
            {
                Text = "Tudo pronto. Você já pode abrir o aplicativo.",
                Foreground = BrushFromHex("#A1A1AA"),
                FontSize = 12.5,
                Margin = new Thickness(0, 6, 0, 0),
                TextWrapping = TextWrapping.Wrap,
                HorizontalAlignment = HorizontalAlignment.Center,
                TextAlignment = TextAlignment.Center
            };
            doneStack.Children.Add(_doneTitle);
            doneStack.Children.Add(_doneSubtitle);
            _donePanel.Child = doneStack;
            body.Children.Add(_donePanel);

            // Footer
            var footer = new Border
            {
                Background = BrushFromHex("#080808"),
                BorderBrush = BrushFromHex("#161616"),
                BorderThickness = new Thickness(0, 1, 0, 0),
                CornerRadius = new CornerRadius(0, 0, 10, 10),
                Padding = new Thickness(24, 0, 24, 0)
            };
            var btnRow = new StackPanel
            {
                Orientation = Orientation.Horizontal,
                HorizontalAlignment = HorizontalAlignment.Center,
                VerticalAlignment = VerticalAlignment.Center
            };
            _cancelBtn = CreateIconButton(
                CreateSolarIcon(
                    18,
                    "#FB7185",
                    "M4.46978 5.53045C4.17689 5.23756 4.17689 4.76269 4.46978 4.46979C4.76268 4.1769 5.23755 4.1769 5.53044 4.46979L19.5303 18.4697C19.8232 18.7626 19.8232 19.2374 19.5303 19.5303C19.2374 19.8232 18.7626 19.8232 18.4697 19.5303L4.46978 5.53045Z",
                    "M5.53717 19.5302C5.24427 19.8231 4.7694 19.8231 4.47651 19.5302C4.18361 19.2373 4.18361 18.7624 4.47651 18.4696L18.4764 4.46967C18.7693 4.17678 19.2442 4.17678 19.5371 4.46967C19.8299 4.76256 19.8299 5.23744 19.5371 5.53033L5.53717 19.5302Z"
                ),
                32,
                32,
                false
            );
            _cancelBtn.ToolTip = "Cancelar";
            _cancelBtn.Margin = new Thickness(0, 0, 8, 0);
            _cancelBtn.Click += new RoutedEventHandler(OnCancelClick);
            btnRow.Children.Add(_cancelBtn);

            _primaryActionBtn = CreateIconButton(
                CreateSolarIcon(
                    18,
                    "#34D399",
                    "M12 16.75C12.2106 16.75 12.4114 16.6615 12.5535 16.5061L16.5535 12.1311C16.833 11.8254 16.8118 11.351 16.5061 11.0715C16.2004 10.792 15.726 10.8132 15.4465 11.1189L12.75 14.0682V3C12.75 2.58579 12.4142 2.25 12 2.25C11.5858 2.25 11.25 2.58579 11.25 3V14.0682L8.55353 11.1189C8.27403 10.8132 7.79963 10.792 7.49393 11.0715C7.18823 11.351 7.16698 11.8254 7.44648 12.1311L11.4465 16.5061C11.5886 16.6615 11.7894 16.75 12 16.75Z",
                    "M3 14.25C3.41421 14.25 3.75 14.5858 3.75 15C3.75 16.4354 3.75159 17.4365 3.85315 18.1919C3.9518 18.9257 4.13225 19.3142 4.40901 19.591C4.68577 19.8678 5.07435 20.0482 5.80812 20.1469C6.56347 20.2484 7.56459 20.25 9 20.25H15C16.4354 20.25 17.4365 20.2484 18.1919 20.1469C18.9257 20.0482 19.3142 19.8678 19.591 19.591C19.8678 19.3142 20.0482 18.9257 20.1469 18.1919C20.2484 17.4365 20.25 16.4354 20.25 15C20.25 14.5858 20.5858 14.25 21 14.25C21.4142 14.25 21.75 14.5858 21.75 15V15.0549C21.75 16.4225 21.75 17.5248 21.6335 18.3918C21.5125 19.2919 21.2536 20.0497 20.6517 20.6516C20.0497 21.2536 19.2919 21.5125 18.3918 21.6335C17.5248 21.75 16.4225 21.75 15.0549 21.75H8.94513C7.57754 21.75 6.47522 21.75 5.60825 21.6335C4.70814 21.5125 3.95027 21.2536 3.34835 20.6517C2.74643 20.0497 2.48754 19.2919 2.36652 18.3918C2.24996 17.5248 2.24998 16.4225 2.25 15.0549C2.25 15.0366 2.25 15.0183 2.25 15C2.25 14.5858 2.58579 14.25 3 14.25Z"
                ),
                32,
                32,
                false
            );
            _primaryActionBtn.ToolTip = "Instalar";
            _primaryActionBtn.Click += new RoutedEventHandler(OnInstallClick);
            btnRow.Children.Add(_primaryActionBtn);

            _launchBtn = CreateIconButton(
                CreateSolarIcon(
                    16,
                    "#34D399",
                    "M22 12C22 10.9648 21.4695 9.92953 20.4086 9.35258L7.59661 2.38548C5.53435 1.26402 3 2.72368 3 5.0329L3 12H22Z",
                    "M7.59662 21.6145L20.4086 14.6474C21.4695 14.0705 22 13.0352 22 12H3L3 18.9671C3 21.2763 5.53435 22.736 7.59662 21.6145Z"
                ),
                32,
                32,
                false
            );
            _launchBtn.ToolTip = "Abrir Midgard";
            _launchBtn.Visibility = Visibility.Collapsed;
            _launchBtn.Click += new RoutedEventHandler(OnLaunchClick);
            btnRow.Children.Add(_launchBtn);

            footer.Child = btnRow;
            Grid.SetRow(footer, 2);
            layout.Children.Add(footer);

            root.Child = layout;
            Content = root;
        }

        private void OnDragWindow(object sender, MouseButtonEventArgs e)
        {
            if (e.ChangedButton == MouseButton.Left)
            {
                DragMove();
            }
        }

        private void OnBrowseClick(object sender, RoutedEventArgs e)
        {
            using (var dialog = new System.Windows.Forms.FolderBrowserDialog())
            {
                dialog.Description = "Escolha a pasta de instalação do Midgard";
                dialog.SelectedPath = _installDir;
                if (dialog.ShowDialog() == System.Windows.Forms.DialogResult.OK &&
                    !string.IsNullOrEmpty(dialog.SelectedPath))
                {
                    string selected = dialog.SelectedPath.TrimEnd('\\');
                    if (!selected.EndsWith("Midgard", StringComparison.OrdinalIgnoreCase))
                    {
                        selected = Path.Combine(selected, "Midgard");
                    }
                    _installDir = selected;
                    _dirText.Text = _installDir;
                }
            }
        }

        private void OnMinimizeClick(object sender, RoutedEventArgs e)
        {
            WindowState = WindowState.Minimized;
        }

        private void OnCancelClick(object sender, RoutedEventArgs e)
        {
            if (_installing) return;
            Close();
        }

        private void OnInstallClick(object sender, RoutedEventArgs e)
        {
            if (_installing) return;
            _installing = true;
            _welcomePanel.Visibility = Visibility.Collapsed;
            _progressPanel.Visibility = Visibility.Visible;
            _primaryActionBtn.IsEnabled = false;
            _cancelBtn.IsEnabled = false;

            StartProgressAnimation();

            string targetDir = _installDir;
            bool isPreview = _preview;
            var worker = new Thread(delegate ()
            {
                int code;
                if (isPreview)
                {
                    Thread.Sleep(2200);
                    code = 0;
                }
                else
                {
                    code = InstallerEngine.RunSilent(targetDir);
                }
                Dispatcher.BeginInvoke(new Action(delegate ()
                {
                    OnInstallCompleted(code);
                }));
            });
            worker.IsBackground = true;
            worker.Start();
        }

        private void StartProgressAnimation()
        {
            var anim = new DoubleAnimation
            {
                From = 40,
                To = 420,
                Duration = TimeSpan.FromSeconds(_preview ? 2.2 : 12),
                EasingFunction = new QuadraticEase { EasingMode = EasingMode.EaseOut }
            };
            _progressFill.BeginAnimation(FrameworkElement.WidthProperty, anim);
        }

        private void OnInstallCompleted(int code)
        {
            _installing = false;
            ExitCode = code;
            _progressPanel.Visibility = Visibility.Collapsed;
            _donePanel.Visibility = Visibility.Visible;
            _primaryActionBtn.Visibility = Visibility.Collapsed;
            _cancelBtn.IsEnabled = true;
            _cancelBtn.ToolTip = "Fechar";

            if (code == 0)
            {
                _doneTitle.Text = "Midgard instalado com sucesso";
                _doneSubtitle.Text = "Instalado em " + _installDir;
                _launchBtn.Visibility = Visibility.Visible;
            }
            else
            {
                _doneTitle.Text = "Falha na instalação";
                _doneTitle.Foreground = BrushFromHex("#FB7185");
                _doneSubtitle.Text = "O instalador retornou o código " + code + ". Tente executar novamente.";
            }
        }

        private void OnLaunchClick(object sender, RoutedEventArgs e)
        {
            if (_preview)
            {
                Close();
                return;
            }
            try
            {
                string exePath = Path.Combine(_installDir, "Midgard.exe");
                if (File.Exists(exePath))
                {
                    Process.Start(new ProcessStartInfo
                    {
                        FileName = exePath,
                        UseShellExecute = true
                    });
                }
            }
            catch
            {
                // Ignore launch failure on close.
            }
            Close();
        }

        private static Button CreateWindowControlButton(string primaryPath, string duotonePath, string hoverFgHex)
        {
            var canvas = new Canvas { Width = 24, Height = 24 };
            var fgBinding = new System.Windows.Data.Binding("Foreground")
            {
                RelativeSource = new System.Windows.Data.RelativeSource(
                    System.Windows.Data.RelativeSourceMode.FindAncestor,
                    typeof(Button),
                    1
                )
            };
            if (!string.IsNullOrEmpty(duotonePath))
            {
                var p1 = new System.Windows.Shapes.Path
                {
                    Data = Geometry.Parse(duotonePath),
                    Opacity = 0.5
                };
                p1.SetBinding(System.Windows.Shapes.Shape.FillProperty, fgBinding);
                canvas.Children.Add(p1);
            }
            if (!string.IsNullOrEmpty(primaryPath))
            {
                var p2 = new System.Windows.Shapes.Path
                {
                    Data = Geometry.Parse(primaryPath)
                };
                p2.SetBinding(System.Windows.Shapes.Shape.FillProperty, fgBinding);
                canvas.Children.Add(p2);
            }

            var iconBox = new Viewbox
            {
                Width = 16,
                Height = 16,
                Stretch = Stretch.Uniform,
                Child = canvas
            };

            var btn = new Button
            {
                Content = iconBox,
                Width = 32,
                Height = 32,
                BorderThickness = new Thickness(0),
                Cursor = Cursors.Hand
            };

            var template = new ControlTemplate(typeof(Button));
            var borderFactory = new FrameworkElementFactory(typeof(Border));
            borderFactory.Name = "WinCtrlBorder";
            borderFactory.SetValue(Border.BackgroundProperty, new TemplateBindingExtension(Control.BackgroundProperty));
            borderFactory.SetValue(Border.CornerRadiusProperty, new CornerRadius(6));

            var presenterFactory = new FrameworkElementFactory(typeof(ContentPresenter));
            presenterFactory.SetValue(FrameworkElement.HorizontalAlignmentProperty, HorizontalAlignment.Center);
            presenterFactory.SetValue(FrameworkElement.VerticalAlignmentProperty, VerticalAlignment.Center);
            borderFactory.AppendChild(presenterFactory);

            template.VisualTree = borderFactory;

            var style = new Style(typeof(Button));
            style.Setters.Add(new Setter(Control.TemplateProperty, template));
            style.Setters.Add(new Setter(Control.BackgroundProperty, Brushes.Transparent));
            style.Setters.Add(new Setter(Control.BorderBrushProperty, Brushes.Transparent));
            style.Setters.Add(new Setter(Control.ForegroundProperty, ArgbBrush(153, 255, 255, 255)));

            var hoverTrigger = new Trigger { Property = UIElement.IsMouseOverProperty, Value = true };
            hoverTrigger.Setters.Add(new Setter(Control.BackgroundProperty, ArgbBrush(15, 255, 255, 255)));
            hoverTrigger.Setters.Add(new Setter(Control.ForegroundProperty, BrushFromHex(hoverFgHex)));
            style.Triggers.Add(hoverTrigger);

            var pressTrigger = new Trigger { Property = System.Windows.Controls.Primitives.ButtonBase.IsPressedProperty, Value = true };
            pressTrigger.Setters.Add(new Setter(Control.BackgroundProperty, ArgbBrush(24, 255, 255, 255)));
            pressTrigger.Setters.Add(new Setter(Control.ForegroundProperty, BrushFromHex(hoverFgHex)));
            style.Triggers.Add(pressTrigger);

            btn.Style = style;
            return btn;
        }

        private static UIElement CreateSolarIcon(double size, string colorHex, string primaryPath, string duotonePath)
        {
            var canvas = new Canvas { Width = 24, Height = 24 };
            if (!string.IsNullOrEmpty(duotonePath))
            {
                canvas.Children.Add(new System.Windows.Shapes.Path
                {
                    Data = Geometry.Parse(duotonePath),
                    Fill = BrushFromHex(colorHex),
                    Opacity = 0.5
                });
            }
            if (!string.IsNullOrEmpty(primaryPath))
            {
                canvas.Children.Add(new System.Windows.Shapes.Path
                {
                    Data = Geometry.Parse(primaryPath),
                    Fill = BrushFromHex(colorHex)
                });
            }
            return new Viewbox
            {
                Width = size,
                Height = size,
                Stretch = Stretch.Uniform,
                Child = canvas
            };
        }

        private static Button CreateIconButton(UIElement icon, double width, double height, bool active)
        {
            return CreateStyledButton(icon, width, height, active);
        }

        private static Button CreateIconTextButton(UIElement icon, string text, double width, double height, bool active)
        {
            var stack = new StackPanel
            {
                Orientation = Orientation.Horizontal,
                VerticalAlignment = VerticalAlignment.Center
            };
            var fe = icon as FrameworkElement;
            if (fe != null)
            {
                fe.Margin = new Thickness(0, 0, 6, 0);
                fe.VerticalAlignment = VerticalAlignment.Center;
            }
            stack.Children.Add(icon);
            stack.Children.Add(new TextBlock
            {
                Text = text,
                VerticalAlignment = VerticalAlignment.Center
            });
            return CreateStyledButton(stack, width, height, active);
        }

        private static Button CreateFlatButton(string text, double width, double height, bool active)
        {
            return CreateStyledButton(text, width, height, active);
        }

        private static Button CreateStyledButton(object content, double width, double height, bool active)
        {
            Brush defaultBg;
            if (active)
            {
                var grad = new LinearGradientBrush();
                grad.StartPoint = new Point(0, 0.5);
                grad.EndPoint = new Point(1, 0.5);
                grad.GradientStops.Add(new GradientStop(Color.FromRgb(25, 25, 25), 0.0));
                grad.GradientStops.Add(new GradientStop(Color.FromRgb(22, 22, 22), 0.5));
                grad.GradientStops.Add(new GradientStop(Color.FromRgb(20, 20, 20), 1.0));
                defaultBg = grad;
            }
            else
            {
                defaultBg = BrushFromHex("#141414");
            }

            Brush defaultBorder = active ? BrushFromHex("#2A2A2A") : BrushFromHex("#222222");
            Brush hoverBorder = BrushFromHex("#2F2F2F");
            Brush pressedBg = BrushFromHex("#1A1A1A");
            Brush defaultFg = active ? Brushes.White : ArgbBrush(204, 255, 255, 255);

            var btn = new Button
            {
                Content = content,
                Width = width,
                Height = height,
                BorderThickness = new Thickness(1),
                FontSize = 12,
                FontWeight = FontWeights.Normal,
                Cursor = Cursors.Hand
            };

            var template = new ControlTemplate(typeof(Button));
            var gridFactory = new FrameworkElementFactory(typeof(Grid));

            var rectFactory = new FrameworkElementFactory(typeof(System.Windows.Shapes.Rectangle));
            rectFactory.Name = "BtnBg";
            rectFactory.SetValue(System.Windows.Shapes.Shape.FillProperty, new TemplateBindingExtension(Control.BackgroundProperty));
            rectFactory.SetValue(System.Windows.Shapes.Shape.StrokeProperty, new TemplateBindingExtension(Control.BorderBrushProperty));
            rectFactory.SetValue(System.Windows.Shapes.Shape.StrokeThicknessProperty, 1.0);
            rectFactory.SetValue(System.Windows.Shapes.Rectangle.RadiusXProperty, 6.0);
            rectFactory.SetValue(System.Windows.Shapes.Rectangle.RadiusYProperty, 6.0);
            gridFactory.AppendChild(rectFactory);

            var presenterFactory = new FrameworkElementFactory(typeof(ContentPresenter));
            presenterFactory.Name = "BtnContent";
            presenterFactory.SetValue(UIElement.OpacityProperty, 1.0);
            presenterFactory.SetValue(FrameworkElement.HorizontalAlignmentProperty, HorizontalAlignment.Center);
            presenterFactory.SetValue(FrameworkElement.VerticalAlignmentProperty, VerticalAlignment.Center);
            gridFactory.AppendChild(presenterFactory);

            template.VisualTree = gridFactory;

            var hoverTrigger = new Trigger { Property = UIElement.IsMouseOverProperty, Value = true };
            hoverTrigger.Setters.Add(new Setter(UIElement.OpacityProperty, 1.0, "BtnContent"));
            template.Triggers.Add(hoverTrigger);

            var pressTrigger = new Trigger { Property = System.Windows.Controls.Primitives.ButtonBase.IsPressedProperty, Value = true };
            pressTrigger.Setters.Add(new Setter(UIElement.OpacityProperty, 1.0, "BtnContent"));
            template.Triggers.Add(pressTrigger);

            var style = new Style(typeof(Button));
            style.Setters.Add(new Setter(Control.TemplateProperty, template));
            style.Setters.Add(new Setter(Control.BackgroundProperty, defaultBg));
            style.Setters.Add(new Setter(Control.BorderBrushProperty, defaultBorder));
            style.Setters.Add(new Setter(Control.ForegroundProperty, defaultFg));

            var styleHover = new Trigger { Property = UIElement.IsMouseOverProperty, Value = true };
            styleHover.Setters.Add(new Setter(Control.BorderBrushProperty, hoverBorder));
            styleHover.Setters.Add(new Setter(Control.ForegroundProperty, Brushes.White));
            style.Triggers.Add(styleHover);

            var stylePress = new Trigger { Property = System.Windows.Controls.Primitives.ButtonBase.IsPressedProperty, Value = true };
            stylePress.Setters.Add(new Setter(Control.BackgroundProperty, pressedBg));
            stylePress.Setters.Add(new Setter(Control.BorderBrushProperty, hoverBorder));
            stylePress.Setters.Add(new Setter(Control.ForegroundProperty, Brushes.White));
            style.Triggers.Add(stylePress);

            btn.Style = style;
            return btn;
        }

        private static SolidColorBrush ArgbBrush(byte a, byte r, byte g, byte b)
        {
            return new SolidColorBrush(Color.FromArgb(a, r, g, b));
        }

        private static SolidColorBrush BrushFromHex(string hex)
        {
            return (SolidColorBrush)new BrushConverter().ConvertFromString(hex);
        }
    }
}

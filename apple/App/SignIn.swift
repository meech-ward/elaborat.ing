import SwiftUI

struct SignIn: View {
  var methods: LibraryPage.Methods?
  let submit: ([String: Any]) async throws -> Void
  private enum Step { case welcome, email, check }
  private enum Action: String {
    case email, code, passkey, google, github
    case local, password = "sign-in", register = "sign-up"
  }
  @State private var step = Step.welcome
  @State private var email = ""
  @State private var code = ""
  @State private var pending: Action?
  @State private var problem: String?
  @FocusState private var activeField: Bool
  @Environment(\.verticalSizeClass) private var height
  @Environment(\.dynamicTypeSize) private var size

  private var address: String { email.trimmingCharacters(in: .whitespacesAndNewlines) }

  var body: some View {
    GeometryReader { geometry in
      ScrollView {
        VStack(spacing: 18) {
          switch step {
          case .welcome: welcome
          case .email, .check: emailForm
          }
          if let problem {
            Text(problem).font(.callout).foregroundStyle(.red)
              .accessibilityLabel("Sign-in problem. " + problem)
          }
          if pending != nil { ProgressView() }
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: 398)
        .padding(24)
        .frame(maxWidth: .infinity, minHeight: geometry.size.height)
      }
      .scrollDismissesKeyboard(.interactively)
    }
    .disabled(pending != nil)
    .task(id: pending) {
      guard let action = pending else { return }
      defer { if !Task.isCancelled { pending = nil } }
      problem = nil
      var command: [String: Any] = ["action": "authenticate", "method": action.rawValue]
      switch action {
      case .local, .password, .register: command = ["action": action.rawValue]
      case .email, .code:
        command["email"] = address
        if action == .code { command["code"] = code.trimmingCharacters(in: .whitespacesAndNewlines) }
      default: break
      }
      do {
        try await submit(command)
        if action == .email, !Task.isCancelled {
          step = .check
          code = ""
          activeField = false
        }
      }
      catch {
        if !Task.isCancelled {
          problem = error.localizedDescription
          UIAccessibility.post(notification: .announcement, argument: problem)
        }
      }
    }
  }

  @ViewBuilder private var welcome: some View {
    if height != .compact, !size.isAccessibilitySize {
      ZStack {
        Image(systemName: "doc.text.fill")
          .font(.system(size: 68)).foregroundStyle(.teal.opacity(0.18))
          .rotationEffect(.degrees(-13)).offset(x: -33)
        Image(systemName: "point.3.connected.trianglepath.dotted")
          .font(.system(size: 41, weight: .medium)).foregroundStyle(.teal)
          .frame(width: 75, height: 75)
          .background(.background, in: RoundedRectangle(cornerRadius: 18))
          .shadow(color: .black.opacity(0.09), radius: 8, y: 3)
          .rotationEffect(.degrees(9)).offset(x: 16, y: 6)
        Image(systemName: "pencil.tip.crop.circle.fill")
          .font(.system(size: 33)).foregroundStyle(.teal).offset(x: 51, y: 36)
      }
      .frame(height: 122).accessibilityHidden(true)
    }
    VStack(spacing: 8) {
      (Text("elaborat") + Text(".ing").foregroundColor(.teal))
        .font(.largeTitle.bold()).accessibilityAddTraits(.isHeader)
      Text("Notes, drawings and diagrams in one workspace.").foregroundStyle(.secondary)
    }
    .padding(.bottom, 8)
    let passkey = methods?.passkeys == true
    if passkey {
      primary("Sign in with a passkey", symbol: "person.badge.key") { pending = .passkey }
    }
    if methods != nil {
      if passkey {
        Button { showEmail() } label: {
          Label("Continue with email", systemImage: "envelope").frame(maxWidth: .infinity, minHeight: 32)
        }.buttonStyle(.bordered).buttonBorderShape(.capsule).controlSize(.large)
      }
      else { primary("Continue with email", symbol: "envelope", action: showEmail) }
      if #available(iOS 17.4, *), let methods, !methods.providers.isEmpty {
        ViewThatFits(in: .horizontal) {
          HStack { providers(methods.providers) }.fixedSize(horizontal: true, vertical: false)
          VStack { providers(methods.providers) }
        }.buttonStyle(.bordered).buttonBorderShape(.capsule)
      }
      Button("Use a password") { pending = .password }.font(.callout)
    }
    else { primary("Sign in", symbol: "person") { pending = .password } }
    Button("Create an account") { pending = .register }
    Divider()
    VStack(spacing: 4) {
      Button("Work on this device only") { pending = .local }
        .frame(minHeight: 44)
        .accessibilityIdentifier("Start writing")
      Text("No account. Your work stays on this device.").font(.footnote).foregroundStyle(.secondary)
    }
  }

  private func primary(_ name: String, symbol: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Label(name, systemImage: symbol).font(.headline).frame(maxWidth: .infinity, minHeight: 32)
    }
    .buttonStyle(.borderedProminent).buttonBorderShape(.capsule).controlSize(.large)
  }

  @ViewBuilder private func providers(_ names: [String]) -> some View {
    if names.contains("google") {
      Button("Google") { pending = .google }.accessibilityLabel("Continue with Google")
    }
    if names.contains("github") {
      Button("GitHub") { pending = .github }.accessibilityLabel("Continue with GitHub")
    }
  }

  private func showEmail() {
    step = .email
    problem = nil
    activeField = true
  }

  @ViewBuilder private var emailForm: some View {
    let checking = step == .check
    Button {
      if checking { showEmail() }
      else { step = .welcome; problem = nil }
    } label: {
      Image(systemName: "chevron.backward").frame(width: 44, height: 44)
    }.accessibilityLabel("Back").frame(maxWidth: .infinity, alignment: .leading)
    Text(checking ? "Check your email" : "Sign in with email").font(.title.bold()).accessibilityAddTraits(.isHeader)
    Text(checking ? "Open the link sent to \(address) on this device, or enter the code." : "We’ll send a one-time link to your inbox.").foregroundStyle(.secondary)
    if checking {
      TextField("Email code", text: $code).textContentType(.oneTimeCode).keyboardType(.numberPad)
        .textFieldStyle(.roundedBorder).focused($activeField)
      primary("Verify code", symbol: "checkmark") { pending = .code }.disabled(code.isEmpty)
      Button("Send another link") { pending = .email }
      Button("Use another address", action: showEmail)
    }
    else {
      TextField("Email address", text: $email).keyboardType(.emailAddress).textContentType(.emailAddress)
        .textInputAutocapitalization(.never).autocorrectionDisabled().textFieldStyle(.roundedBorder).focused($activeField)
        .submitLabel(.send).onSubmit { if address.contains("@") { pending = .email } }
      primary("Send link", symbol: "arrow.right") { pending = .email }.disabled(!address.contains("@"))
    }
  }
}

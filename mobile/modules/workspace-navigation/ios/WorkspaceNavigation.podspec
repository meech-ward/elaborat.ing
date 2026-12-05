Pod::Spec.new do |s|
  s.name = 'WorkspaceNavigation'
  s.version = '1.0.0'
  s.summary = 'UIKit navigation for the persistent workbench'
  s.description = s.summary
  s.license = { :type => 'MIT' }
  s.author = 'elaborat.ing'
  s.homepage = 'https://elaborat.ing'
  s.source = { :git => 'https://github.com/meech-ward/elaborat.ing.git' }
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.swift'
end
